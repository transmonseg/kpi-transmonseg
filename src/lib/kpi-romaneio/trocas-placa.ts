// Troca de placa informada pela operação (tela "Placas do dia", 05/10):
// "a carga da placa X da escala foi feita pela placa Y". Aplicada logo depois
// do parse da Escala/Romaneio, antes de tudo -- o resto da geração já vê a
// placa que realmente rodou.
import { normPlaca } from '@/lib/unitrac-api'

export type TrocaPlaca = { carga: string | null; placaEscala: string; placaReal: string }

export function normalizarPlacaDigitada(s: string): string {
  return normPlaca(s.trim())
}

const PLACA_INTEIRA = /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/

/** Placa digitada inteira ou só o final ("9C84", como a operação escreve no
 *  grupo): completa pela frota quando o final é único. */
export function completarPlaca(digitada: string, frota: string[]): { placa: string } | { erro: string } {
  const p = normalizarPlacaDigitada(digitada)
  if (PLACA_INTEIRA.test(p)) return { placa: p }
  if (p.length < 3 || p.length > 6) return { erro: 'Placa inválida.' }
  const achadas = [...new Set(frota.map(normPlaca))].filter(f => PLACA_INTEIRA.test(f) && f.endsWith(p))
  if (achadas.length === 1) return { placa: achadas[0] }
  if (achadas.length === 0) return { erro: `Nenhuma placa da frota termina em ${p}.` }
  return { erro: `Mais de uma placa termina em ${p} (${achadas.slice(0, 4).join(', ')}). Digite a placa inteira.` }
}

/** Placa digitada na tela -> placa inteira. Inteira não consulta a frota; só o
 *  final consulta (fail-open: frota fora do ar vira pedido de placa inteira). */
export async function resolverPlacaDigitada(
  digitada: string,
  buscarFrota: () => Promise<string[]>,
): Promise<{ placa: string } | { erro: string }> {
  const direta = completarPlaca(digitada, [])
  if ('placa' in direta || direta.erro === 'Placa inválida.') return direta
  const frota = await buscarFrota().catch(() => [] as string[])
  if (frota.length === 0) return { erro: 'Não consegui consultar a frota agora. Digite a placa inteira.' }
  return completarPlaca(digitada, frota)
}

/** Substitui placaEscala -> placaReal no romaneio e na escala. Troca com
 *  `carga` só vale pra aquela carga; sem carga, pra todas da placa no dia.
 *  A troca da carga vale mais que a da placa inteira, em qualquer ordem (21/12:
 *  a 105447 confirmada no TTH6H80 foi parar no RBH4F35 quando a mútua do
 *  RBI1A49 veio depois). Entre trocas do mesmo tipo, a última da lista vence. */
export function aplicarTrocasDePlaca<
  R extends { carga: string; placa: string },
  E extends { carga: string; placaRaw: string; placaNorm: string },
>(romaneio: R[], escala: E[], trocas: TrocaPlaca[]): { romaneio: R[]; escala: E[]; aplicadas: number } {
  const destino = (carga: string, placa: string): string | null => {
    const p = normPlaca(placa)
    let daCarga: string | null = null
    let daPlaca: string | null = null
    for (const t of trocas) {
      if (normPlaca(t.placaEscala) !== p) continue
      const c = t.carga?.trim() ?? ''
      if (c === '') daPlaca = normPlaca(t.placaReal)
      else if (c === carga.trim()) daCarga = normPlaca(t.placaReal)
    }
    return daCarga ?? daPlaca
  }
  let aplicadas = 0
  const novoRomaneio = romaneio.map(l => {
    const real = destino(l.carga, l.placa)
    if (!real) return l
    aplicadas++
    return { ...l, placa: real }
  })
  const novaEscala = escala.map(e => {
    const real = destino(e.carga, e.placaNorm)
    return real ? { ...e, placaRaw: real, placaNorm: real } : e
  })
  return { romaneio: novoRomaneio, escala: novaEscala, aplicadas }
}

/** Trocas registradas pra empresa/dia. Falha de leitura NÃO quebra a geração
 *  (devolve vazio) -- mesmo padrão fail-open de buscarPlacasSemRastreador. */
export async function buscarTrocasDoDia(empresa: string, data: string, aoFalhar?: () => void): Promise<TrocaPlaca[]> {
  try {
    const { createServiceClient } = await import('@/lib/supabase/service')
    const { data: linhas, error } = await createServiceClient()
      .from('kpi_troca_placa')
      .select('carga, placa_escala, placa_real')
      .eq('empresa', empresa)
      .eq('data', data)
      .order('criado_em', { ascending: true })
    if (error) throw new Error(error.message)
    return (linhas ?? []).map(l => ({ carga: l.carga as string | null, placaEscala: l.placa_escala as string, placaReal: l.placa_real as string }))
  } catch (err) {
    console.error('trocas de placa indisponivel:', err)
    aoFalhar?.()
    return []
  }
}

// Troca com modo (13/10): a operação escolhe COMO trocar. Sempre ancorado nas
// placas de ESCALA ORIGINAL (A e B que ela digita), nunca no estado já
// recalculado -- é o que destrava a troca mútua (antes, depois do 1º lado a
// placa de destino re-rotulava e o 2º lado ficava ambíguo).
export type ModoTroca = 'redirecionar' | 'mutua' | 'substituir'
export type MovimentoTroca = { de: string; para: string; carga: string | null }
export type DecisaoTroca = { linhas: TrocaPlaca[]; movimentos: MovimentoTroca[] } | { erro: string }

/** Monta as linhas a gravar em kpi_troca_placa e os movimentos a mandar ao
 *  monitoramento, por modo:
 *  - redirecionar: 1 carga de A -> B (carga obrigatória).
 *  - substituir: a placa A inteira -> B (todas as cargas, carga nula).
 *  - mutua: A <-> B, placa inteira, ancorado na escala original. */
export function decidirTroca(
  modo: ModoTroca,
  params: { placaA: string; placaB: string; carga?: string | null },
): DecisaoTroca {
  const A = normalizarPlacaDigitada(params.placaA)
  const B = normalizarPlacaDigitada(params.placaB)
  if (!A || !B || A === B) return { erro: 'Escolha duas placas diferentes.' }
  const carga = params.carga?.trim() || null
  if (modo === 'redirecionar') {
    if (!carga) return { erro: 'Escolha a carga a redirecionar.' }
    return { linhas: [{ carga, placaEscala: A, placaReal: B }], movimentos: [{ de: A, para: B, carga }] }
  }
  if (modo === 'substituir') {
    return { linhas: [{ carga: null, placaEscala: A, placaReal: B }], movimentos: [{ de: A, para: B, carga: null }] }
  }
  // mutua
  return {
    linhas: [{ carga: null, placaEscala: A, placaReal: B }, { carga: null, placaEscala: B, placaReal: A }],
    movimentos: [{ de: A, para: B, carga: null }, { de: B, para: A, carga: null }],
  }
}

export type DecisaoTrocaManual =
  | { acao: 'inserir' | 'atualizar' | 'desfazer'; placaEscala: string; placaReal: string; moverNoMonitoramentoDe: string }
  | { erro: string }

/** Campo "redirecionar carga pra outra placa" (08/10, ideia do cliente): a
 *  operação escolhe a carga e digita a placa que de fato rodou. A tela mostra
 *  a placa JÁ trocada, então com troca existente a escala é a original dela e
 *  voltar pra ela desfaz. `moverNoMonitoramentoDe` = placa que tem as NFs hoje. */
export function decidirTrocaManual(
  existente: { placaEscala: string; placaReal: string } | null,
  placaDaTela: string,
  placaNova: string,
): DecisaoTrocaManual {
  const nova = normalizarPlacaDigitada(placaNova)
  const atual = existente ? normalizarPlacaDigitada(existente.placaReal) : normalizarPlacaDigitada(placaDaTela)
  if (!nova || nova === atual) return { erro: 'A placa nova é a mesma da carga.' }
  if (!existente) return { acao: 'inserir', placaEscala: atual, placaReal: nova, moverNoMonitoramentoDe: atual }
  const escala = normalizarPlacaDigitada(existente.placaEscala)
  return { acao: nova === escala ? 'desfazer' : 'atualizar', placaEscala: escala, placaReal: nova, moverNoMonitoramentoDe: atual }
}
