import { NextRequest, NextResponse } from 'next/server'
import { hojeBR } from '@/lib/data-br'
import { createServiceClient } from '@/lib/supabase/service'
import { EMPRESA_NUTRIMAX, EMPRESA_RIOQUALITY, COD_USER_NUTRIMAX } from '@/lib/kpi-romaneio/constants'
import { normalizarPlacaDigitada, decidirTrocaManual, decidirTroca, resolverPlacaDigitada, type ModoTroca } from '@/lib/kpi-romaneio/trocas-placa'
import { buscarFrota } from '@/lib/unitrac-api'
import { calcularAoVivo, entradaRioQualityDoDia, type ClienteAoVivo } from '@/lib/kpi-romaneio/ao-vivo-servico'
import { buscarFrotaRioQuality } from '@/lib/kpi-rioquality/frota'
import { linhasTrocaRQ } from '@/lib/kpi-rioquality/trocas-rq'
import { acessoAoVivo } from '../acesso'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// "Confirmar troca" / "Redirecionar carga" do Ao vivo. A operação escolhe o
// MODO (13/10): redirecionar (1 carga A->B), substituir (placa A inteira ->B)
// ou mútua (A<->B). Grava em kpi_troca_placa, passa as NFs certas pro carro no
// monitoramento e recalcula. Por enquanto só Nutry Max (a RQ não tem o mesmo
// conceito de carga/frota -- ver plano 2026-10-13, Frente A deferida pra RQ).
const MODOS: ModoTroca[] = ['redirecionar', 'mutua', 'substituir']
const DATA_RE = /^\d{4}-\d{2}-\d{2}$/

/** 24/11: a Rio Quality usa a mesma troca, com o ROMANEIO no lugar da carga. */
type Ctx = { cliente: ClienteAoVivo; empresa: string; romaneio: (data: string) => Promise<LinhaRomaneio[] | null> }
const CTX: Record<ClienteAoVivo, Ctx> = {
  nutrimax: { cliente: 'nutrimax', empresa: EMPRESA_NUTRIMAX, romaneio: data => romaneioNutryDoDia(data) },
  rioquality: { cliente: 'rioquality', empresa: EMPRESA_RIOQUALITY, romaneio: async data => {
    const e = await entradaRioQualityDoDia(data, { semTrocas: true })
    return e ? linhasTrocaRQ(e) : null
  } },
}

export async function POST(req: NextRequest) {
  const b = (await req.json().catch(() => ({}))) as { cliente?: unknown; modo?: unknown; data?: unknown; id?: unknown; carga?: unknown; placaEscala?: unknown; placaReal?: unknown; placaB?: unknown }
  const ctx = CTX[b.cliente === 'rioquality' ? 'rioquality' : 'nutrimax']
  const a = await acessoAoVivo(ctx.cliente)
  if (!a.ok) return a.resp
  const quem = `${a.email ?? 'operador'} (Ao vivo)`
  // D-28 (F1-05): "Placas do dia" desfaz pela mesma rota (move as NFs de volta).
  if (b.modo === 'desfazer') return desfazer(ctx, b.id, quem)
  const modo: ModoTroca = MODOS.includes(b.modo as ModoTroca) ? (b.modo as ModoTroca) : 'redirecionar'
  // D-28: "Placas do dia" registra também dia já passado (dia fechado).
  const hoje = hojeBR()
  const data = b.data == null || b.data === '' ? hoje : b.data
  if (typeof data !== 'string' || !DATA_RE.test(data) || data > hoje) return new NextResponse('Data inválida.', { status: 400 })
  const frota = ctx.cliente === 'rioquality'
    ? async () => [...(await buscarFrotaRioQuality()).keys()]
    : async () => (await buscarFrota(COD_USER_NUTRIMAX)).map(v => v.placaNorm)

  if (modo === 'redirecionar') return redirecionar(ctx, b, data, quem, frota)
  return trocaDePlacas(ctx, modo, b, data, quem, frota)
}

/** Modo atual (1 carga -> outra placa), com insert/atualizar/desfazer. */
async function redirecionar(
  ctx: Ctx, b: { carga?: unknown; placaEscala?: unknown; placaReal?: unknown },
  data: string, quem: string, frota: () => Promise<string[]>,
): Promise<NextResponse> {
  const carga = typeof b.carga === 'string' ? b.carga.trim() : ''
  let placaTela = typeof b.placaEscala === 'string' ? normalizarPlacaDigitada(b.placaEscala) : ''
  const digitada = typeof b.placaReal === 'string' ? normalizarPlacaDigitada(b.placaReal) : ''
  // F1-03 (KN-01): placa da escala vazia = carga do pão que veio SEM PLACA;
  // só com a carga (senão pegaria toda carga sem placa do dia).
  if (!carga || !digitada) return new NextResponse(placaTela === '' && !carga ? 'Carga sem placa: informe o número da carga.' : 'Troca inválida.', { status: 400 })
  const rp = await resolverPlacaDigitada(digitada, frota)
  if ('erro' in rp) return new NextResponse(rp.erro, { status: 400 })
  // NFs ANTES de gravar: sem elas a troca não é registrada (antes gravava e
  // respondia 409, deixando a troca no KPI e nada no monitoramento).
  // Dia sem romaneio guardado no Ao vivo (antes de 02/10): só o KPI muda.
  const romaneio = await ctx.romaneio(data)
  const linhasCarga = (romaneio ?? []).filter(l => l.carga === carga && l.nf)
  const nfs = [...new Set(linhasCarga.map(l => l.nf as string))]
  const comPlaca = [...new Set(linhasCarga.map(l => normalizarPlacaDigitada(l.placa ?? '')).filter(Boolean))]
  if (placaTela === '' && comPlaca.length > 0) return new NextResponse(`A carga ${carga} tem placa (${comPlaca.join(', ')}): informe a placa da escala.`, { status: 400 })
  const svc = createServiceClient()
  const { data: ja } = await svc.from('kpi_troca_placa').select('id, placa_escala, placa_real').eq('empresa', ctx.empresa).eq('data', data).eq('carga', carga).order('id', { ascending: false }).limit(1)
  const existente = ja?.[0] ? { placaEscala: ja[0].placa_escala as string, placaReal: ja[0].placa_real as string } : null
  // R1 (revisão Fase 1): sem troca da carga, a placa da escala gravada tem
  // que ser a do romaneio (aplicarTrocasDePlaca compara com ela). "5J17"
  // completa pela placa da carga; com troca existente a tela é ignorada.
  if (!existente && placaTela !== '') {
    const p = await placaDaEscala(placaTela, linhasCarga.length > 0 ? comPlaca : null, carga, frota)
    if ('erro' in p) return new NextResponse(p.erro, { status: 400 })
    placaTela = p.placa
  }
  const d = decidirTrocaManual(existente, placaTela, rp.placa)
  if ('erro' in d) return new NextResponse(d.erro, { status: 400 })
  if (romaneio && d.acao !== 'desfazer' && nfs.length === 0) return new NextResponse('Não achei as NFs dessa carga no romaneio do dia.', { status: 409 })
  if (d.acao === 'inserir') {
    const { error } = await svc.from('kpi_troca_placa').insert({ empresa: ctx.empresa, data, carga, placa_escala: d.placaEscala, placa_real: d.placaReal, responsavel: quem })
    if (error) return new NextResponse(error.message, { status: 500 })
  } else {
    const q = svc.from('kpi_troca_placa')
    const { error } = d.acao === 'desfazer'
      ? await q.delete().eq('empresa', ctx.empresa).eq('data', data).eq('carga', carga)
      : await q.update({ placa_real: d.placaReal, responsavel: quem }).eq('empresa', ctx.empresa).eq('data', data).eq('carga', carga)
    if (error) return new NextResponse(error.message, { status: 500 })
  }
  const monitoramento = !romaneio
    ? { ok: false, erro: `dia ${data} sem romaneio no Ao vivo: o monitoramento não foi atualizado (gere o KPI do dia de novo)` }
    : nfs.length ? await trocarNoMonitoramento(data, d.moverNoMonitoramentoDe, d.placaReal, nfs) : { ok: true, pontos: 0 }
  void calcularAoVivo(ctx.cliente, data).catch(() => {})
  return NextResponse.json({ ok: true, modo: 'redirecionar', acao: d.acao, placaReal: d.placaReal, monitoramento })
}

/** Placa da escala digitada (inteira ou só o final) -> a placa da carga no
 *  romaneio do dia. `daCarga` null = dia/carga sem romaneio no Ao vivo: aí
 *  completa pela frota, como a rota antiga de "Placas do dia". */
async function placaDaEscala(
  digitada: string, daCarga: string[] | null, carga: string, frota: () => Promise<string[]>,
): Promise<{ placa: string } | { erro: string }> {
  if (daCarga == null) return resolverPlacaDigitada(digitada, frota)
  if (daCarga.length === 0) return { erro: `A carga ${carga} veio sem placa: deixe a placa da escala vazia.` }
  const achadas = daCarga.filter(p => p === digitada || (digitada.length >= 3 && p.endsWith(digitada)))
  if (achadas.length === 1) return { placa: achadas[0] }
  return { erro: `A carga ${carga} está na placa ${daCarga.join(', ')} no romaneio do dia, não em ${digitada}.` }
}

/** D-28 (F1-05): desfaz uma troca registrada (tela "Placas do dia"): apaga a
 *  linha e devolve as NFs ao carro da escala no monitoramento. */
async function desfazer(ctx: Ctx, idBruto: unknown, quem: string): Promise<NextResponse> {
  const id = Number(idBruto)
  if (!Number.isInteger(id) || id <= 0) return new NextResponse('Id inválido.', { status: 400 })
  const svc = createServiceClient()
  const { data: linha } = await svc.from('kpi_troca_placa').select('id, data, carga, placa_escala, placa_real').eq('empresa', ctx.empresa).eq('id', id).maybeSingle()
  if (!linha) return new NextResponse('Troca não encontrada.', { status: 404 })
  const data = linha.data as string
  const carga = (linha.carga as string | null)?.trim() || null
  const escala = normalizarPlacaDigitada((linha.placa_escala as string | null) ?? '')
  const real = normalizarPlacaDigitada(linha.placa_real as string)
  const nfs = carga ? await nfsDaCarga(ctx, data, carga) : await nfsDaPlaca(ctx, data, escala)
  const { error } = await svc.from('kpi_troca_placa').delete().eq('empresa', ctx.empresa).eq('id', id)
  if (error) return new NextResponse(error.message, { status: 500 })
  const monitoramento = nfs.length === 0
    ? { ok: true, pontos: 0 }
    : escala === ''
      // O monitoramento não tem "carro vazio" pra onde voltar: fica no real.
      ? { ok: false, erro: `carga sem placa: no monitoramento as ${nfs.length} notas continuam no ${real}` }
      : await trocarNoMonitoramento(data, real, escala, nfs)
  void calcularAoVivo(ctx.cliente, data).catch(() => {})
  console.log(`[troca] desfeita id ${id} (${data} ${carga ?? 'placa inteira'} ${escala || 'sem placa'}->${real}) por ${quem}`)
  return NextResponse.json({ ok: true, modo: 'desfazer', data, monitoramento })
}

/** Modos substituir (A->B placa inteira) e mútua (A<->B). Ancorado nas placas
 *  de escala original; captura as NFs de cada placa ANTES de aplicar. */
async function trocaDePlacas(
  ctx: Ctx, modo: ModoTroca,
  b: { placaEscala?: unknown; placaB?: unknown },
  data: string, quem: string, frota: () => Promise<string[]>,
): Promise<NextResponse> {
  const digA = typeof b.placaEscala === 'string' ? b.placaEscala : ''
  const digB = typeof b.placaB === 'string' ? b.placaB : ''
  if (!digA || !digB) return new NextResponse('Escolha as duas placas.', { status: 400 })
  const rA = await resolverPlacaDigitada(digA, frota)
  if ('erro' in rA) return new NextResponse(rA.erro, { status: 400 })
  const rB = await resolverPlacaDigitada(digB, frota)
  if ('erro' in rB) return new NextResponse(rB.erro, { status: 400 })
  const d = decidirTroca(modo, { placaA: rA.placa, placaB: rB.placa })
  if ('erro' in d) return new NextResponse(d.erro, { status: 400 })

  // Captura as NFs de cada movimento ANTES de aplicar (romaneio original).
  const comNfs = await Promise.all(d.movimentos.map(async (m) => ({ m, nfs: await nfsDaPlaca(ctx, data, m.de) })))

  const svc = createServiceClient()
  // Idempotência: limpa as trocas de placa (carga nula) dessas placas no dia e regrava.
  const placas = [...new Set(d.linhas.map(l => l.placaEscala))]
  await svc.from('kpi_troca_placa').delete().eq('empresa', ctx.empresa).eq('data', data).is('carga', null).in('placa_escala', placas)
  const { error } = await svc.from('kpi_troca_placa').insert(d.linhas.map(l => ({ empresa: ctx.empresa, data, carga: null, placa_escala: l.placaEscala, placa_real: l.placaReal, responsavel: quem })))
  if (error) return new NextResponse(error.message, { status: 500 })

  const movimentos: Array<{ de: string; para: string; monitoramento: { ok: boolean; pontos?: number; erro?: string }; semNotas?: boolean }> = []
  for (const { m, nfs } of comNfs) {
    if (nfs.length === 0) { movimentos.push({ de: m.de, para: m.para, monitoramento: { ok: true, pontos: 0 }, semNotas: true }); continue }
    movimentos.push({ de: m.de, para: m.para, monitoramento: await trocarNoMonitoramento(data, m.de, m.para, nfs) })
  }
  void calcularAoVivo(ctx.cliente, data).catch(() => {})
  return NextResponse.json({ ok: true, modo, movimentos })
}

/** NFs de uma carga no romaneio do dia (normal + pão). */
async function nfsDaCarga(ctx: Ctx, data: string, carga: string): Promise<string[]> {
  const linhas = (await ctx.romaneio(data)) ?? []
  return [...new Set(linhas.filter(l => l.carga === carga && l.nf).map(l => l.nf as string))]
}

/** NFs de uma placa no romaneio do dia (normal + pão). Placa = a de escala
 *  original (o romaneio guardado ainda não tem a troca aplicada). Carga com
 *  troca própria fica de fora: já está no carro dela (21/12, RBI1A49/105447). */
async function nfsDaPlaca(ctx: Ctx, data: string, placa: string): Promise<string[]> {
  const p = normalizarPlacaDigitada(placa)
  const linhas = (await ctx.romaneio(data)) ?? []
  const { data: trocas, error } = await createServiceClient().from('kpi_troca_placa').select('carga, placa_escala').eq('empresa', ctx.empresa).eq('data', data)
  if (error) throw new Error(error.message)
  const comTroca = new Set((trocas ?? [])
    .filter(t => normalizarPlacaDigitada((t.placa_escala as string | null) ?? '') === p)
    .map(t => (t.carga as string | null)?.trim()).filter(Boolean))
  return [...new Set(linhas.filter(l => l.placa && normalizarPlacaDigitada(l.placa) === p && l.nf && !comTroca.has(l.carga?.trim())).map(l => l.nf as string))]
}

type LinhaRomaneio = { nf?: string; carga?: string; placa?: string }
/** Romaneio da Nutry do dia (normal + pão); null = dia sem romaneio no Ao vivo. */
async function romaneioNutryDoDia(data: string): Promise<LinhaRomaneio[] | null> {
  const { data: d } = await createServiceClient().from('kpi_ao_vivo_dia').select('romaneio, pao')
    .eq('cliente', 'nutrimax').eq('data', data).maybeSingle()
  if (!d) return null
  return [...((d.romaneio as LinhaRomaneio[] | null) ?? []), ...(((d.pao as { linhas?: LinhaRomaneio[] } | null)?.linhas) ?? [])]
}

async function trocarNoMonitoramento(data: string, placaDe: string, placaPara: string, nfs: string[]): Promise<{ ok: boolean; pontos?: number; erro?: string }> {
  const chave = process.env.MOTOR_SECRET
  if (!chave) return { ok: false, erro: 'MOTOR_SECRET ausente' }
  try {
    const r = await fetch(`${process.env.MONITORAMENTO_URL ?? 'http://127.0.0.1:3010'}/api/romaneio/trocar-veiculo`, {
      method: 'POST', headers: { 'x-motor-key': chave, 'content-type': 'application/json' },
      body: JSON.stringify({ data, placaDe, placaPara, nfs }), signal: AbortSignal.timeout(20_000),
    })
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; pontos?: number; jaNoDestino?: number; erro?: string }
    if (!j.ok) return { ok: false, erro: j.erro ?? `HTTP ${r.status}` }
    // F1-05 (ING-01): havia NFs e nada mudou de carro = erro visível (o
    // monitoramento antigo respondia ok:true pontos:0 sem mover nada).
    if ((j.pontos ?? 0) + (j.jaNoDestino ?? 0) === 0) return { ok: false, erro: `nenhum ponto mudou de carro no monitoramento (${nfs.length} notas de ${placaDe || 'sem placa'})` }
    return { ok: true, pontos: j.pontos }
  } catch (err) {
    return { ok: false, erro: err instanceof Error ? err.message : String(err) }
  }
}
