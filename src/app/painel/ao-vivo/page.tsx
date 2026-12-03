'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { MagnifyingGlass, DownloadSimple, UploadSimple, MapPin, WarningCircle, CaretDown, CaretLeft, MapTrifold, ArrowsLeftRight, Article } from '@phosphor-icons/react/dist/ssr'
import type { EstadoAoVivo } from '@/lib/kpi-romaneio/ao-vivo-servico'
import type { SugestaoTroca } from '@/lib/kpi-romaneio/sugerir-trocas'
import type { PlacaAoVivo, NfAoVivo, SituacaoNf } from '@/lib/kpi-romaneio/ao-vivo'
import { resumirInvestigacao } from '@/lib/kpi-romaneio/investigacao-resumo'
import { buscarNfs, filtrarNfs, type FiltroNf } from '@/lib/kpi-romaneio/ao-vivo-busca'
import { CATEGORIAS_INVESTIGACAO, GRUPOS_INVESTIGACAO, ROTULO_INVESTIGACAO, fraseInvestigacao, rotuloCurto } from '@/lib/kpi-romaneio/investigacao-rotulos'
import { juntarEstado, mensagemFalhaCarga } from '@/lib/kpi-romaneio/ao-vivo-carga'
import { buscarComSessao, lerJson, SessaoVencida } from '@/lib/sessao-fetch'
import { SubirRomaneio, ReciboEnvio, type EnvioRomaneio } from './subir-romaneio'
import { useRolarQuandoPronto } from './rolar-quando-pronto'
import { montarPayloadTroca } from './troca-payload'
import { textoSugestao, corpoSugestao } from './sugestao-texto'
import { mensagemDaTroca, type RespostaTroca } from '../nutrimax/placas/troca-dia'
import { baixarPendentes } from './baixar-pendentes'
import { linkMonitoramento, mostraVerNoMonitoramento, enderecoLimpo } from './link-monitoramento'
import { linhasPendentes } from '@/lib/kpi-romaneio/relatorio-pendentes'
import { avisoVersaoRegras } from '@/lib/kpi-romaneio/versao-regras-aviso'
import { bannerFusion, type StatusFusion } from '@/lib/kpi-rioquality/status-fusion'
import type { ModoTroca } from '@/lib/kpi-romaneio/trocas-placa'
import { metaDoCliente } from '@/lib/kpi/metas'
import { linhaMeta, placaAbaixoDaMeta, placaSemHorarioBase, ordenarPioresPrimeiro } from '@/lib/kpi-romaneio/resumo-dia'
import { motivoLegivel } from '@/lib/kpi-romaneio/fila-conferir'
import { FilaConferir } from './fila-conferir'
import { ConfirmarNf } from './confirmar-nf'
import { ChecklistManha } from './checklist-manha'

// Tela "Ao vivo" (spec 2026-10-06-kpi-ao-vivo-design.md). Cor/status de cada
// NF vem do último cálculo do KPI (a mesma regra da planilha); o cronômetro e
// a posição vêm da camada "agora" e só mostram — nunca mudam o resultado.

type Cliente = 'nutrimax' | 'rioquality'
// 16/11: a partir de quantos clientes pulados o Ao vivo avisa.
const NOME_CLIENTE: Record<Cliente, string> = { nutrimax: 'Nutry Max', rioquality: 'Rio Quality' }
type Agora = { posicao: { lat: number | null; lng: number | null; datagps: string | null } | null; parada: { inicio: string } | null; nf: { nf: string; cliente: string } | null; consultadoEm: string }
type Estado = EstadoAoVivo & { data: string; hoje: string; historico: boolean; dias: string[]; clientes: Cliente[]; fonte?: 'ao_vivo' | 'geracao' | null; geracaoId?: string | null; versaoRegrasAtual?: string | null; fusion?: StatusFusion | null }

/** "2026-10-03" -> "sex, 03/10". */
function rotuloDia(d: string): string {
  const [a, m, dia] = d.split('-').map(Number)
  const sem = new Date(Date.UTC(a, m - 1, dia, 12)).toLocaleDateString('pt-BR', { weekday: 'short', timeZone: 'UTC' }).replace('.', '')
  return `${sem}, ${String(dia).padStart(2, '0')}/${String(m).padStart(2, '0')}`
}

const UMA_HORA = 3600

function relogio(seg: number): string {
  const s = Math.max(0, Math.floor(seg))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}
function hhmm(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })
}
const desde = (iso: string, agoraMs: number) => (agoraMs - Date.parse(iso)) / 1000

const COR_SITUACAO: Record<SituacaoNf, string> = {
  entregue: 'var(--color-success)',
  sem_rastreador: '#64748b',
  pendente: 'transparent',
  nao_confirmada: 'var(--color-danger)',
  nao_foi: 'var(--color-danger)',
  revisar: 'var(--color-warning)',
  fora_da_conta: '#cbd5e1',
}
const ROTULO_SITUACAO: Record<SituacaoNf, string> = {
  entregue: 'Entregue',
  sem_rastreador: 'Sem rastreador',
  pendente: 'Pendente',
  nao_confirmada: 'Não confirmada',
  nao_foi: 'Não foi ao cliente',
  revisar: 'A revisar',
  fora_da_conta: 'Fora da conta',
}

export default function AoVivoPage() {
  const [estado, setEstado] = useState<Estado | null>(null)
  const [erroCarga, setErroCarga] = useState<string | null>(null)
  // ?placa=&nf=&data= (volta da tela "Entrega no mapa"): abre direto nelas.
  const daUrl = () => (typeof window === 'undefined' ? new URLSearchParams() : new URLSearchParams(window.location.search))
  const [placaSel, setPlacaSel] = useState<string | null>(() => daUrl().get('placa'))
  const [nfAberta, setNfAberta] = useState<string | null>(() => daUrl().get('nf'))
  const [agora, setAgora] = useState<Record<string, Agora>>({})
  const [agoraMs, setAgoraMs] = useState(() => Date.now())
  const [busca, setBusca] = useState('')
  // Notas da placa aberta: todas, só pendentes ou só entregues (pedido 06/10).
  const [filtroNf, setFiltroNf] = useState<FiltroNf>('todas')
  // F3-02 (AC-06): chips da lista de placas.
  const [filtroPlacas, setFiltroPlacas] = useState<'todas' | 'abaixo' | 'base'>('todas')
  const [gerando, setGerando] = useState(false)
  const [subindo, setSubindo] = useState(false)
  // Resultado do último envio: romaneio/pão também foram pro Monitoramento?
  const [ultimoEnvio, setUltimoEnvio] = useState<EnvioRomaneio | null>(null)
  // Celular: lista de placas OU detalhe (no computador, os dois lado a lado).
  const [vendoDetalhe, setVendoDetalhe] = useState(() => !!daUrl().get('placa'))
  // Dia escolhido (null = hoje, ao vivo). Dia passado = histórico guardado.
  const [dataSel, setDataSel] = useState<string | null>(() => daUrl().get('data'))
  // Nutry Max ou Rio Quality (05/10). ?cliente= na URL (volta do monitoramento).
  const [cliente, setCliente] = useState<Cliente>(() => (daUrl().get('cliente') === 'rioquality' ? 'rioquality' : 'nutrimax'))
  const CLIENTE = cliente

  // Cálculo que a tela já tem (do mesmo cliente/dia): o servidor só reenvia se mudou.
  const estadoRef = useRef<Estado | null>(null)
  estadoRef.current = estado
  const clienteDoEstado = useRef<string | null>(null)
  const [falhaSeguida, setFalhaSeguida] = useState(0)
  const carregar = useCallback(async () => {
    const ant = estadoRef.current
    const mesmoDia = !!ant && !ant.historico && !dataSel && ant.data === ant.hoje && clienteDoEstado.current === CLIENTE
    const tenho = mesmoDia && ant?.resultado ? `&tenho=${encodeURIComponent(ant.resultado.marca ?? ant.resultado.calculadoEm)}` : ''
    try {
      // F3-11: sessão vencida leva ao login (sem "Unexpected token <" em loop).
      const r = await buscarComSessao(`/api/kpi/ao-vivo?cliente=${CLIENTE}${dataSel ? `&data=${dataSel}` : ''}${tenho}`, { cache: 'no-store' })
      // Login só da Rio Quality: abre direto nela.
      if (r.status === 403 && CLIENTE === 'nutrimax') { setCliente('rioquality'); return }
      if (!r.ok) throw new Error(await r.text())
      const novo = await lerJson<Estado & { resultadoInalterado?: true }>(r)
      setEstado(prev => juntarEstado(mesmoDia ? prev : null, novo))
      clienteDoEstado.current = CLIENTE
      setErroCarga(null)
      setFalhaSeguida(0)
    } catch (e) {
      // Falha de rede não apaga a tela: mantém os últimos dados e tenta de novo em 10 s.
      setErroCarga(mensagemFalhaCarga(e, !!estadoRef.current))
      // Sessão vencida: a tela já está indo para o login; não agenda nova tentativa.
      if (e instanceof SessaoVencida) return
      setFalhaSeguida(n => n + 1)
    }
  }, [dataSel, cliente]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (falhaSeguida === 0) return
    const t = setTimeout(carregar, 10_000)
    return () => clearTimeout(t)
  }, [falhaSeguida, carregar])

  // Estado: a cada 60 s (10 s enquanto o primeiro cálculo ainda não saiu).
  // Depende só de um booleano: depender do objeto `resultado` recarregaria
  // em loop (cada carga cria um objeto novo).
  const esperandoPrimeiro = !!estado?.dia && !estado?.resultado
  useEffect(() => {
    void carregar()
    if (dataSel) return // dia passado não muda
    const t = setInterval(carregar, esperandoPrimeiro ? 10_000 : 60_000)
    return () => clearInterval(t)
  }, [carregar, esperandoPrimeiro, dataSel])

  // Relógio da tela: 1 s.
  useEffect(() => {
    const t = setInterval(() => setAgoraMs(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  // F3-02 (AC-06): piores primeiro (menor taxa da placa); carga sem placa e
  // placa só sem rastreador vão pro fim.
  const placas = useMemo(() => ordenarPioresPrimeiro(estado?.resultado?.placas ?? []), [estado])
  const meta = metaDoCliente(cliente)
  const qtdAbaixo = useMemo(() => placas.filter(p => placaAbaixoDaMeta(p, meta)).length, [placas, meta])
  const qtdSemBase = useMemo(() => placas.filter(placaSemHorarioBase).length, [placas])

  // Busca também por cliente e número da nota (06/10, tia Érica).
  const qtdPendentes = useMemo(() => linhasPendentes(placas).length, [placas])
  const achados = useMemo(() => buscarNfs(placas, busca), [placas, busca])
  const filtradas = useMemo(() => {
    const b = busca.trim().toUpperCase()
    const doChip = filtroPlacas === 'abaixo' ? placas.filter(p => placaAbaixoDaMeta(p, meta)) : filtroPlacas === 'base' ? placas.filter(placaSemHorarioBase) : placas
    if (!b) return doChip
    const comNota = new Set(achados.map(a => a.placa))
    return doChip.filter(p => p.placa.includes(b) || p.motorista.toUpperCase().includes(b) || p.destino.toUpperCase().includes(b) || comNota.has(p.placa))
  }, [placas, busca, achados, filtroPlacas, meta])

  const placa = placas.find(p => p.placa === placaSel) ?? filtradas[0] ?? placas[0] ?? null

  // Camada "agora" da placa aberta: a cada 30 s.
  useEffect(() => {
    if (!placa || dataSel) return
    const alvo = placa.placa
    let vivo = true
    const buscar = () => buscarComSessao(`/api/kpi/ao-vivo/agora?cliente=${CLIENTE}&placa=${alvo}`, { cache: 'no-store' })
      .then(r => (r.ok ? lerJson<Agora>(r) : null))
      .then((a: Agora | null) => { if (vivo && a) setAgora(prev => ({ ...prev, [alvo]: a })) })
      .catch(() => {})
    buscar()
    const t = setInterval(buscar, 30_000)
    return () => { vivo = false; clearInterval(t) }
  }, [placa?.placa, dataSel]) // eslint-disable-line react-hooks/exhaustive-deps

  // F3-07 revisão (R8): rolagem até o envio espera a tela do cliente carregar.
  const rolarPara = useRolarQuandoPronto(!!estado)


  async function gerarAgora() {
    setGerando(true)
    try {
      const r = await fetch(`/api/kpi/ao-vivo/gerar?cliente=${CLIENTE}`, { method: 'POST' })
      if (!r.ok) throw new Error(await r.text())
      const blob = await r.blob()
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `KPI-${cliente === 'rioquality' ? 'Rio-Quality' : 'Nutry-Max'}-${estado?.data ?? ''}.xlsx`
      a.click()
      URL.revokeObjectURL(a.href)
    } catch (e) {
      setErroCarga(e instanceof Error ? e.message : 'Não consegui gerar o KPI.')
    } finally {
      setGerando(false)
    }
  }

  // F2-05: dia travado no envio manual -> "voltar a puxar da Fusion" (troca a
  // planilha subida pela da Fusion; por isso confirma). F4-09: vem o mesmo
  // Relatório de Entregas (55 colunas); só a grade de reserva vem sem bairro.
  const [voltandoFusion, setVoltandoFusion] = useState(false)
  const [msgFusion, setMsgFusion] = useState<string | null>(null)
  async function voltarAPuxarDaFusion() {
    if (!window.confirm('A planilha subida à mão será trocada pelo Relatório de Entregas puxado da Fusion (o mesmo arquivo, com bairro e NF) e a Fusion volta a ser consultada a cada 10 min. Se o relatório falhar, vem a versão sem bairro, com aviso. Continuar?')) return
    setVoltandoFusion(true)
    setMsgFusion(null)
    try {
      const r = await fetch('/api/kpi/ao-vivo/fusion?cliente=rioquality', { method: 'POST' })
      const j = (await r.json().catch(() => ({}))) as { motivo?: string; nfs?: number; aviso?: string | null }
      setMsgFusion(r.ok ? `Dia voltou para a Fusion: ${j.nfs ?? 0} notas. O KPI recalcula em uns 3 minutos.${j.aviso ? ` ${j.aviso}` : ''}`
        : j.motivo === 'sem_dados_fusion' ? 'A Fusion ainda não tem o romaneio de hoje. O dia continua com o envio manual.'
        : 'A Fusion não respondeu. O dia continua com o envio manual.')
      await carregar()
    } catch {
      setMsgFusion('Não consegui falar com o servidor. O dia continua com o envio manual.')
    } finally {
      setVoltandoFusion(false)
    }
  }

  // F3-03: "Entregue por outra placa" na fila leva à troca de carga (só Nutry, hoje).
  function abrirTrocaDeCarga() {
    const d = document.getElementById('trocar-carga') as HTMLDetailsElement | null
    if (!d) return
    d.open = true
    d.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  async function baixarRelatorioPendentes() {
    if (!estado) return
    try {
      const n = await baixarPendentes(placas, NOME_CLIENTE[cliente], estado.data, cliente)
      if (n === 0) setErroCarga('Nenhuma nota pendente ou não entregue para baixar.')
    } catch (e) {
      setErroCarga(e instanceof Error ? e.message : 'Não consegui gerar o relatório de pendentes.')
    }
  }

  if (!estado) {
    return <div className="mx-auto w-full max-w-[1280px]"><div className="h-24 animate-pulse rounded-[20px] bg-[var(--color-bg-subtle)]" />{erroCarga && <p className="mt-4 text-[13px] text-[var(--color-danger)]">{erroCarga}</p>}</div>
  }

  const r = estado.resultado
  const historico = estado.historico
  const trocarCliente = (c: Cliente) => { setCliente(c); setDataSel(null); setPlacaSel(null); setNfAberta(null); setVendoDetalhe(false); setAgora({}); setBusca(''); setFiltroPlacas('todas'); setEstado(null); setUltimoEnvio(null) }
  const trocarDia = (d: string) => { setDataSel(d === estado.hoje ? null : d); setPlacaSel(null); setNfAberta(null); setVendoDetalhe(false); setAgora({}); setBusca(''); setFiltroPlacas('todas') }

  // F3-07: "Subir" do checklist da manhã abre o envio do cliente do item.
  // Revisão (R8): trocarCliente zera o estado; a rolagem espera a carga
  // (useRolarQuandoPronto) em vez de um setTimeout de 150 ms.
  const subirDoChecklist = (c: Cliente) => {
    if (c !== cliente) trocarCliente(c)
    setSubindo(true)
    rolarPara('subir-romaneio')
  }

  return (
    <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-5">
      {/* F3-07 (ACH-04): checklist da manhã + aviso interno de romaneio ausente. */}
      {!historico && <ChecklistManha recarga={ultimoEnvio} onSubir={subirDoChecklist} />}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2.5">
            {!historico && (
              <span className="relative flex size-2.5">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-[var(--color-success)] opacity-60 motion-reduce:hidden" />
                <span className="relative inline-flex size-2.5 rounded-full bg-[var(--color-success)]" />
              </span>
            )}
            <h1 className="text-[26px] font-semibold tracking-[-0.02em] text-[var(--color-fg)]">{historico ? `${NOME_CLIENTE[cliente]} em ${rotuloDia(estado.data).split(', ')[1]}` : `${NOME_CLIENTE[cliente]} ao vivo`}</h1>
          </div>
          {historico ? (
            <p className="text-[14px] text-[var(--color-fg-muted)]">
              {r ? (<><FraseResumo r={r} /> {estado.fonte === 'geracao' ? 'KPI gerado' : 'Último cálculo'} em {new Date(r.calculadoEm).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', ' às')}.</>)
                : 'Nada guardado deste dia.'}
            </p>
          ) : r ? (
            <p className="text-[14px] text-[var(--color-fg-muted)]">
              <FraseResumo r={r} aoVivo /> Atualizado às {hhmm(r.calculadoEm)}{estado.calculando ? ', recalculando agora' : ''}.
            </p>
          ) : estado.dia ? (
            <p className="text-[14px] text-[var(--color-fg-muted)]">Romaneio recebido às {hhmm(estado.dia.enviadoEm)}: {estado.dia.nfs} notas em {estado.dia.placas} placas. Calculando o KPI pela primeira vez — leva uns 3 minutos.</p>
          ) : (
            <p className="text-[14px] text-[var(--color-fg-muted)]">{cliente === 'rioquality' ? 'Suba o relatório de entregas de hoje' : 'Suba o romaneio de hoje'} para começar a acompanhar as entregas.</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {estado.clientes.length > 1 && (
            <div role="tablist" aria-label="Cliente" className="flex h-10 items-center gap-1 rounded-full border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-1">
              {estado.clientes.map(c => (
                <button key={c} type="button" role="tab" aria-selected={c === cliente} onClick={() => trocarCliente(c)}
                  className={`h-8 rounded-full px-3.5 text-[13px] font-semibold transition-colors ${c === cliente ? 'bg-[var(--color-navy-700)] text-white' : 'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]'}`}>
                  {NOME_CLIENTE[c]}
                </button>
              ))}
            </div>
          )}
          <label className="relative inline-flex h-10 items-center rounded-full border border-[var(--color-border)] bg-[var(--color-bg-elevated)] pl-4 pr-9 text-[13px] font-semibold text-[var(--color-fg)] transition hover:border-[var(--color-border-strong)]">
            <span className="sr-only">Dia</span>
            <select value={estado.data} onChange={e => trocarDia(e.target.value)} className="appearance-none bg-transparent outline-none">
              <option value={estado.hoje}>Hoje, ao vivo</option>
              {estado.dias.map(d => <option key={d} value={d}>{rotuloDia(d)}</option>)}
            </select>
            <CaretDown size={13} className="pointer-events-none absolute right-3.5 text-[var(--color-fg-subtle)]" />
          </label>
          {r && qtdPendentes > 0 && (
            <button type="button" onClick={baixarRelatorioPendentes} className="inline-flex h-10 items-center gap-2 rounded-full border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-4 text-[13px] font-semibold text-[var(--color-fg)] transition hover:border-[var(--color-border-strong)] active:scale-[0.98]">
              <DownloadSimple size={15} weight="bold" />Baixar pendentes ({qtdPendentes.toLocaleString('pt-BR')})
            </button>
          )}
          {historico && estado.geracaoId && (
            <a href={`/api/kpi/historico/${estado.geracaoId}/xlsx`} className="inline-flex h-10 items-center gap-2 rounded-full bg-[var(--color-navy-700)] px-5 text-[13px] font-semibold text-white transition hover:bg-[var(--color-navy-800)]">
              <DownloadSimple size={15} weight="bold" />Baixar planilha
            </a>
          )}
        {!historico && estado.dia && (
          <>
            <button type="button" onClick={() => setSubindo(s => !s)} className="inline-flex h-10 items-center gap-2 rounded-full border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-4 text-[13px] font-semibold text-[var(--color-fg)] transition hover:border-[var(--color-border-strong)]">
              <UploadSimple size={15} weight="bold" />Trocar romaneio
            </button>
            <button type="button" onClick={gerarAgora} disabled={gerando} className="inline-flex h-10 items-center gap-2 rounded-full bg-[var(--color-navy-700)] px-5 text-[13px] font-semibold text-white transition hover:bg-[var(--color-navy-800)] active:scale-[0.98] disabled:opacity-50">
              <DownloadSimple size={15} weight="bold" />{gerando ? 'Gerando… (uns 3 min)' : 'Gerar KPI agora'}
            </button>
          </>
        )}
        </div>
      </header>

      {/* F3-02 (AC-06): "X% · meta Y% · faltam N · K fora da conta" + Resumo do dia. */}
      {r && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] text-[var(--color-fg-muted)]">
          <strong className="font-semibold tabular-nums text-[var(--color-fg)]">{linhaMeta(r.resumo, meta).texto}</strong>
          <Link href={`/painel/resumo-dia?cliente=${cliente}&data=${estado.data}`} className="inline-flex items-center gap-1 font-semibold text-[var(--color-navy-700)] hover:underline">
            <Article size={14} weight="bold" />Resumo do dia
          </Link>
        </p>
      )}
      {estado.ultimoErro && (!r || Date.parse(estado.ultimoErro.em) > Date.parse(r.calculadoEm)) && (
        <p className="inline-flex items-center gap-2 rounded-2xl bg-[var(--color-warning-soft)] px-4 py-2.5 text-[13px] text-[var(--color-warning-soft-fg)]">
          <WarningCircle size={16} weight="fill" />O último cálculo falhou às {hhmm(estado.ultimoErro.em)}. A tela mostra os dados de {hhmm(r?.calculadoEm)}; o próximo cálculo tenta de novo.
        </p>
      )}
      {/* F2-05 (KRQ-05): Fusion fora ou dia travado no envio manual (só RQ, só hoje). */}
      {!historico && cliente === 'rioquality' && (() => {
        const b = bannerFusion(estado.fusion ?? null, estado.dia ? { fonte: estado.dia.fonte ?? null, enviadoEm: estado.dia.enviadoEm } : null)
        if (!b) return msgFusion && <p className="text-[13px] text-[var(--color-fg-muted)]">{msgFusion}</p>
        return (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl bg-[var(--color-warning-soft)] px-4 py-2.5 text-[13px] text-[var(--color-warning-soft-fg)]">
            <span className="inline-flex items-center gap-2"><WarningCircle size={16} weight="fill" />{b.texto}</span>
            {b.acao === 'voltar_fusion' && (
              <button type="button" onClick={voltarAPuxarDaFusion} disabled={voltandoFusion}
                className="inline-flex h-8 items-center rounded-full border border-current px-3.5 text-[12.5px] font-semibold transition hover:bg-white/40 active:scale-[0.98] disabled:opacity-50">
                {voltandoFusion ? 'Puxando…' : 'Voltar a puxar da Fusion'}
              </button>
            )}
            {msgFusion && <span className="w-full text-[12.5px]">{msgFusion}</span>}
          </div>
        )
      })()}
      {/* F1-11 (KN-08): aviso do cálculo que não muda a taxa (ex.: conferência de endereço indisponível). */}
      {r?.avisos?.map(a => (
        <p key={a} className="inline-flex items-center gap-2 rounded-2xl bg-[var(--color-warning-soft)] px-4 py-2.5 text-[13px] text-[var(--color-warning-soft-fg)]">
          <WarningCircle size={16} weight="fill" />{a}
        </p>
      ))}
      {/* F2-13 (KRQ-12): dia calculado com outra versão das regras não se compara direto. */}
      {r && (() => {
        const aviso = avisoVersaoRegras(r.versaoRegras, estado.versaoRegrasAtual)
        return aviso && (
          <p title={`Regras do dia: ${r.versaoRegras ?? 'sem registro'} · regras atuais: ${estado.versaoRegrasAtual}`} className="inline-flex items-center gap-2 rounded-2xl bg-[var(--color-warning-soft)] px-4 py-2.5 text-[13px] text-[var(--color-warning-soft-fg)]">
            <WarningCircle size={16} weight="fill" />{aviso}
          </p>
        )
      })()}
      {/* 17/11 (Érica): ordem da rota é relatório do fim do dia, não aviso na hora -- o banner "placas pulando" saiu. */}
      {/* 16/11: sem a ordem da rota do dia (RQ) o relatório "quem seguiu a rota" fica vazio. */}
      {cliente === 'rioquality' && r && !r.ordemRota && (
        <p className="inline-flex flex-wrap items-center gap-2 rounded-2xl bg-[var(--color-warning-soft)] px-4 py-2.5 text-[13px] text-[var(--color-warning-soft-fg)]">
          <WarningCircle size={16} weight="fill" />A ordem da rota {historico ? 'deste dia' : 'de hoje'} ainda não entrou: sem ela não dá pra ver quem seguiu a roteirização.
          <a href="/painel/rioquality/ordem-rota" className="font-semibold underline">Subir o relatório de ordem</a>
        </p>
      )}
      {erroCarga && <p className="text-[13px] text-[var(--color-danger)]">{erroCarga}</p>}
      {!historico && (() => {
        const longas = placas
          // 14/11: só entra quem o cálculo deu como parado NO CLIENTE (rota acabou,
          // parada longe da rota ou depois da volta ficam de fora); o "agora"
          // da placa aberta só atualiza o relógio.
          .map(p => ({ p, inicio: !p.paradaAtual ? null : agora[p.placa] ? agora[p.placa].parada?.inicio ?? null : p.paradaAtual.inicio, cliente: agora[p.placa]?.nf?.cliente ?? p.paradaAtual?.cliente ?? null }))
          .filter((x): x is { p: PlacaAoVivo; inicio: string; cliente: string | null } => !!x.inicio && desde(x.inicio, agoraMs) >= UMA_HORA)
          .sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio))
        if (!longas.length) return null
        return (
          <section role="alert" className="flex flex-col gap-2 rounded-2xl border border-[#f3d9b1] bg-[#fff7ec] px-4 py-3">
            <p className="inline-flex items-center gap-2 text-[13px] font-semibold text-[#8a4b08]">
              <WarningCircle size={16} weight="fill" />{longas.length === 1 ? '1 placa parada há mais de 1 hora no cliente' : `${longas.length} placas paradas há mais de 1 hora no cliente`}
            </p>
            <div className="flex flex-wrap gap-2">
              {longas.map(({ p, inicio, cliente }) => (
                <button key={p.placa} type="button" onClick={() => { setPlacaSel(p.placa); setNfAberta(null); setVendoDetalhe(true) }}
                  className="inline-flex items-center gap-2 rounded-full border border-[#f3d9b1] bg-white px-3 py-1.5 text-[12.5px] text-[#8a4b08] transition hover:border-[#e8b874]">
                  <span className="font-semibold">{p.placa}</span>
                  {cliente && <span className="max-w-[220px] truncate">{cliente}</span>}
                  <span className="font-semibold tabular-nums">{relogio(desde(inicio, agoraMs))}</span>
                </button>
              ))}
            </div>
          </section>
        )
      })()}
      {!historico && r?.sugestoesTroca && r.sugestoesTroca.length > 0 && (
        <TrocasSugeridas cliente={cliente} sugestoes={r.sugestoesTroca} onConfirmada={carregar} />
      )}
      {!historico && r && <RedirecionarCarga cliente={cliente} placas={placas} onConfirmada={carregar} />}
      {/* F3-03 (ACH-02): fila "Conferir" -- o que conferir primeiro e a conferência por NF. */}
      {r && <FilaConferir key={`${cliente}-${estado.data}`} cliente={cliente} nomeCliente={NOME_CLIENTE[cliente]} data={estado.data} historico={historico} placas={placas} resumo={r.resumo} meta={meta} onMudou={carregar}
        onTrocarCarga={!historico ? abrirTrocaDeCarga : undefined} />}
      {r && <InvestigacaoNaoEntregues placas={placas} onPlaca={pl => { setPlacaSel(pl); setNfAberta(null); setVendoDetalhe(true) }} />}
      {/* F3-06 (ING-10, ING-16): recibo do último envio -- contagens e divergências, sem bloquear. */}
      {ultimoEnvio && <ReciboEnvio envio={ultimoEnvio} />}

      {!historico && (!estado.dia || subindo) && (
        <section id="subir-romaneio" className="dash-card p-6">
          <h2 className="mb-1 text-[16px] font-semibold text-[var(--color-fg)]">{cliente === 'rioquality' ? (estado.dia ? 'Trocar o relatório de entregas de hoje' : 'Relatório de entregas de hoje') : (estado.dia ? 'Trocar ou completar o romaneio de hoje' : 'Romaneio de hoje')}</h2>
          <p className="mb-5 text-[13px] text-[var(--color-fg-muted)]">{cliente === 'rioquality' ? 'A mesma planilha da tela Gerar KPI da Rio Quality.' : 'Os mesmos PDFs da tela Gerar KPI, soltos de uma vez.'} O sistema guarda só o que leu e recalcula o KPI a cada 10 minutos.{cliente !== 'rioquality' && estado.dia ? ' Esqueceu um arquivo? Envie só ele: o que já foi enviado continua.' : ''}</p>
          <SubirRomaneio cliente={CLIENTE} compacto={!!estado.dia} onEnviado={r => { setSubindo(false); setUltimoEnvio(r); carregar() }} />
        </section>
      )}

      {!historico && estado.dia && !r && !subindo && (
        <section className="dash-card flex items-center gap-4 p-6">
          <span className="size-5 animate-spin rounded-full border-2 border-[var(--color-border)] border-t-[var(--color-navy-700)]" />
          <p className="text-[14px] text-[var(--color-fg-muted)]">Calculando o KPI de hoje com as mesmas regras da planilha…</p>
        </section>
      )}

      {r && placa && (
        <div className="grid items-start gap-5 lg:grid-cols-[340px_minmax(0,1fr)]">
          <aside aria-label="Placas" className={`dash-card flex-col overflow-hidden lg:flex lg:h-[calc(100dvh-190px)] lg:min-h-[420px] ${vendoDetalhe ? 'hidden' : 'flex'}`}>
            <div className="border-b border-[var(--color-border)] p-3">
              <label className="flex h-10 items-center gap-2 rounded-xl bg-[var(--color-bg-subtle)] px-3 text-[var(--color-fg-muted)]">
                <MagnifyingGlass size={15} />
                <input aria-label="Buscar placa, cliente ou nota" value={busca} onChange={e => setBusca(e.target.value)} placeholder="Buscar placa, cliente ou nota" className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--color-fg)] outline-none" />
              </label>
              {/* F3-02 (AC-06): chips que ignoram SEM PLACA e placa sem rastreador. */}
              <div role="radiogroup" aria-label="Filtrar placas" className="mt-2 flex flex-wrap gap-1.5">
                {([['todas', 'Todas', null], ['abaixo', 'Abaixo da meta', qtdAbaixo], ['base', 'Sem horário da base', qtdSemBase]] as const).map(([f, rotulo, qtd]) => (
                  <button key={f} type="button" role="radio" aria-checked={filtroPlacas === f} onClick={() => setFiltroPlacas(f)} disabled={qtd === 0}
                    className={`h-7 rounded-full px-3 text-[12px] font-semibold transition-colors disabled:opacity-40 ${filtroPlacas === f ? 'bg-[var(--color-navy-700)] text-white' : 'bg-[var(--color-bg-subtle)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]'}`}>
                    {rotulo}{qtd != null ? ` (${qtd})` : ''}
                  </button>
                ))}
              </div>
            </div>
            <ul className="min-h-0 flex-1 overflow-y-auto">
              {achados.length > 0 && (
                <li className="border-b border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-4 py-2 text-[12px] font-semibold text-[var(--color-fg-muted)]">
                  {achados.length === 1 ? '1 nota encontrada' : `${achados.length}${achados.length >= 30 ? '+' : ''} notas encontradas`}
                </li>
              )}
              {achados.map(({ placa: pl, nf: n }) => (
                <li key={`achado-${pl}-${n.carga}-${n.nf}`}>
                  <button type="button" onClick={() => { setPlacaSel(pl); setNfAberta(n.nf); setFiltroNf('todas'); setVendoDetalhe(true); setTimeout(() => document.getElementById(`nf-${n.carga}-${n.nf}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 120) }}
                    className="block w-full border-b border-[var(--color-border)] px-4 py-2.5 text-left transition-colors hover:bg-[var(--color-bg-subtle)] focus-visible:outline-2 focus-visible:outline-[var(--color-navy-700)]">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-[13px] font-medium text-[var(--color-fg)]">{n.cliente || 'Cliente sem nome'}</span>
                      <span className="shrink-0 text-[12px] font-semibold" style={{ color: n.situacao === 'entregue' ? 'var(--color-success)' : undefined }}>{ROTULO_SITUACAO[n.situacao]}</span>
                    </span>
                    <span className="mt-0.5 block text-[12px] tabular-nums text-[var(--color-fg-muted)]">NF {n.nf} · {pl}{n.chegada ? ` · chegou ${n.chegada}` : ''}</span>
                  </button>
                </li>
              ))}
              {achados.length > 0 && filtradas.length > 0 && (
                <li className="border-b border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-4 py-2 text-[12px] font-semibold text-[var(--color-fg-muted)]">Placas</li>
              )}
              {filtradas.map(p => (
                <LinhaPlaca key={p.placa} p={p} ativa={p.placa === placa.placa} agora={historico ? undefined : agora[p.placa]} agoraMs={agoraMs} historico={historico} onClick={() => { setPlacaSel(p.placa); setNfAberta(null); setVendoDetalhe(true) }} />
              ))}
              {filtradas.length === 0 && <li className="px-4 py-10 text-center text-[13px] text-[var(--color-fg-muted)]">{busca.trim() ? `Nenhuma placa com “${busca}”.` : 'Nenhuma placa neste filtro.'}</li>}
            </ul>
          </aside>

          <div className={vendoDetalhe ? 'block' : 'hidden lg:block'}>
            <button type="button" onClick={() => setVendoDetalhe(false)} className="mb-3 inline-flex h-10 items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-4 text-[13px] font-semibold text-[var(--color-fg)] lg:hidden">
              <CaretLeft size={14} weight="bold" />Todas as placas
            </button>
          <DetalhePlaca p={placa} data={estado.data} cliente={cliente} agora={historico ? undefined : agora[placa.placa]} agoraMs={agoraMs} historico={historico} nfAberta={nfAberta} onNf={nf => setNfAberta(a => (a === nf ? null : nf))} filtroNf={filtroNf} onFiltroNf={setFiltroNf} onMudou={carregar} />
          </div>
        </div>
      )}
    </div>
  )
}

/** Taxa do KPI (a mesma da planilha: fora da conta não entra) e as notas. */
function FraseResumo({ r, aoVivo = false }: { r: NonNullable<Estado['resultado']>; aoVivo?: boolean }) {
  const o = r.ordemRota
  // 12/11: ordem da roteirização (RQ) logo depois da taxa.
  const ordem = o && o.entregas > 0 ? <> <span className="whitespace-nowrap">Ordem da rota: <strong className="text-[var(--color-fg)] tabular-nums">{o.pct.toLocaleString('pt-BR')}%</strong> das entregas na sequência planejada ({o.naOrdem.toLocaleString('pt-BR')} de {o.entregas.toLocaleString('pt-BR')}).</span></> : null
  return <><FraseTaxa r={r} aoVivo={aoVivo} />{ordem}</>
}

function FraseTaxa({ r, aoVivo = false }: { r: NonNullable<Estado['resultado']>; aoVivo?: boolean }) {
  const n = (x: number) => x.toLocaleString('pt-BR')
  // Dia em andamento (06/10, "97% às 9h é impossível"): a taxa do KPI só conta
  // as notas já resolvidas -- de manhã quase tudo está aguardando e ela fica
  // perto de 100%. O que importa ao vivo é quanto do dia já foi entregue.
  const entregues = r.placas.reduce((s, p) => s + p.nfs.filter(x => x.situacao === 'entregue').length, 0)
  if (aoVivo && r.resumo.aguardando > 0) {
    return <><strong className="text-[var(--color-fg)] tabular-nums">{n(entregues)} de {n(r.resumo.totalNfs)} notas entregues ({Math.round((100 * entregues) / Math.max(1, r.resumo.totalNfs))}%)</strong>, {n(r.resumo.aguardando)} aguardando.{r.resumo.taxa != null ? ` Taxa do KPI até agora (só as já resolvidas): ${r.resumo.taxa.toLocaleString('pt-BR')}%.` : ''}</>
  }
  if (r.resumo.taxa != null && r.resumo.entregues != null && r.resumo.nfsNaConta != null) {
    return <><strong className="text-[var(--color-fg)] tabular-nums">{r.resumo.taxa.toLocaleString('pt-BR')}% no KPI</strong>, {n(r.resumo.entregues)} de {n(r.resumo.nfsNaConta)} notas na conta entregues.</>
  }
  return <><strong className="text-[var(--color-fg)] tabular-nums">{r.resumo.pct}% entregue</strong>, {n(r.resumo.feitas)} de {n(r.resumo.totalNfs)} notas.</>
}

/** Voltou à base de vez: chegada à base registrada e nenhuma NF pendente,
 *  ou a chegada é depois da última saída de cliente (rota encerrada). */
function voltouABase(p: PlacaAoVivo): boolean {
  if (!p.chegadaBase) return false
  if (!p.nfs.some(n => n.situacao === 'pendente')) return true
  const ultimaSaida = p.nfs.map(n => n.saida).filter((x): x is string => !!x).sort().pop()
  return !!ultimaSaida && hhmm(p.chegadaBase) >= ultimaSaida
}

const KM_JA_EM_ROTA = 3

function situacaoAgora(p: PlacaAoVivo, a: Agora | undefined, agoraMs: number, historico = false): { texto: string; tempo: string | null; tom: 'cliente' | 'longe' | 'rota' | 'fim' } {
  // Parada em andamento: a da consulta "agora" da placa aberta (30 s) ou, pras
  // outras, a do último cálculo (10 min).
  const inicioParada = a?.parada?.inicio ?? (!historico ? p.paradaAtual?.inicio : null)
  if (inicioParada) {
    const s = desde(inicioParada, agoraMs)
    return { texto: 'No cliente', tempo: relogio(s), tom: s >= UMA_HORA ? 'longe' : 'cliente' }
  }
  if (voltouABase(p)) return { texto: `Voltou à base às ${hhmm(p.chegadaBase)}`, tempo: null, tom: 'fim' }
  if (p.saidaBase) return { texto: historico ? `Saiu às ${hhmm(p.saidaBase)}, sem volta registrada` : `Saiu às ${hhmm(p.saidaBase)}`, tempo: historico ? null : relogio(desde(p.saidaBase, agoraMs)), tom: historico ? 'fim' : 'rota' }
  // Carro que dorme fora da base (motoristas da região dos Lagos, achado 06/10
  // RQV5F67): nunca registra saída, mas já está rodando.
  if (p.km != null && p.km >= KM_JA_EM_ROTA) return { texto: historico ? 'Rodou sem saída da base registrada' : 'Em rota (saída da base não registrada)', tempo: null, tom: historico ? 'fim' : 'rota' }
  return { texto: p.feitas > 0 ? 'Sem horário de saída' : 'Ainda não saiu da base', tempo: null, tom: 'fim' }
}

const COR_TOM = { cliente: 'text-[#1d4fa8]', longe: 'text-[#b45309]', rota: 'text-[var(--color-fg-muted)]', fim: 'text-[var(--color-fg-muted)]' }

/** Carga do pão vem do Romaneio do Pão como "PAO-<n>". */
const ehCargaPao = (c: string) => /^PAO-/i.test(c)
function rotuloPao(p: PlacaAoVivo): string | null {
  const pao = p.nfs.filter(n => ehCargaPao(n.carga)).length
  if (!pao) return null
  return pao === p.nfs.length ? 'Carro do pão' : 'Também leva pão'
}

function SeloPao({ texto }: { texto: string }) {
  return <span className="shrink-0 rounded-full bg-[#fdf3e3] px-2 py-0.5 text-[11px] font-semibold text-[#8a4b08]">{texto}</span>
}

function LinhaPlaca({ p, ativa, agora, agoraMs, historico, onClick }: { p: PlacaAoVivo; ativa: boolean; agora: Agora | undefined; agoraMs: number; historico: boolean; onClick: () => void }) {
  const s = situacaoAgora(p, agora, agoraMs, historico)
  return (
    <li>
      <button type="button" onClick={onClick} aria-current={ativa ? 'true' : undefined}
        className={`block w-full border-b border-[var(--color-border)] px-4 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[var(--color-navy-700)] ${ativa ? 'bg-[var(--color-bg-subtle)] shadow-[inset_3px_0_0_var(--color-navy-700)]' : 'hover:bg-[var(--color-bg-subtle)]'}`}>
        <span className="flex items-baseline justify-between gap-2">
          <span className="flex min-w-0 items-center gap-2">
            <span className="text-[14px] font-semibold text-[var(--color-fg)]">{p.placa === 'SEM PLACA' || !p.placa ? 'Carga sem placa' : p.placa}</span>
            {rotuloPao(p) && <SeloPao texto={rotuloPao(p)!} />}
          </span>
          <span className="text-[15px] font-semibold tabular-nums text-[var(--color-fg)]">{p.pct}%</span>
        </span>
        <span className="mt-2 block h-1 overflow-hidden rounded-full bg-[var(--color-border)]">
          <span className="block h-full rounded-full transition-[width] duration-700" style={{ width: `${p.pct}%`, background: p.pct === 100 ? 'var(--color-success)' : 'var(--color-navy-700)' }} />
        </span>
        <span className="mt-2 flex items-center justify-between gap-2 text-[12px]">
          <span className="truncate text-[var(--color-fg-muted)]">{s.texto === 'No cliente' ? `No cliente · ${p.destino}` : s.texto}</span>
          {s.tempo && <span className={`shrink-0 font-semibold tabular-nums ${COR_TOM[s.tom]}`}>{s.tempo}</span>}
        </span>
        {p.ordemRota && (
          <span className={`mt-1 block text-[12px] tabular-nums ${p.ordemRota.pct < 70 ? 'font-semibold text-[#b45309]' : 'text-[var(--color-fg-muted)]'}`}>
            Ordem da rota: {p.ordemRota.naOrdem} de {p.ordemRota.entregas} na sequência ({p.ordemRota.pct.toLocaleString('pt-BR')}%){p.ordemRota.invertidas ? ' · de trás pra frente' : ''}
          </span>
        )}
      </button>
    </li>
  )
}

function DetalhePlaca({ p, data, cliente, agora, agoraMs, historico, nfAberta, onNf, filtroNf, onFiltroNf, onMudou }: { p: PlacaAoVivo; data: string; cliente: Cliente; agora: Agora | undefined; agoraMs: number; historico: boolean; nfAberta: string | null; onNf: (nf: string) => void; filtroNf: FiltroNf; onFiltroNf: (f: FiltroNf) => void; onMudou: () => void }) {
  const s = situacaoAgora(p, agora, agoraMs, historico)
  const nfAgora = agora?.nf?.nf ?? (!historico ? p.paradaAtual?.nf ?? null : null)
  const clienteAgora = agora?.nf?.cliente ?? (!historico ? p.paradaAtual?.cliente ?? null : null)
  const inicioAgora = agora?.parada?.inicio ?? (!historico ? p.paradaAtual?.inicio ?? null : null)
  const contagem = (sit: SituacaoNf) => p.nfs.filter(n => n.situacao === sit).length
  return (
    <section className="flex min-w-0 flex-col gap-4">
      <div className="dash-card grid gap-5 p-5 sm:grid-cols-[minmax(0,1.2fr)_repeat(3,minmax(0,1fr))]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[24px] font-semibold tracking-[-0.02em] text-[var(--color-fg)]">{p.placa}</h2>
            {rotuloPao(p) && <SeloPao texto={rotuloPao(p)!} />}
          </div>
          <p className="line-clamp-2 text-[13px] leading-snug text-[var(--color-fg-muted)]">{p.motorista || 'Motorista não informado'}, {p.destino}</p>
        </div>
        <Dado rotulo="Entregas" valor={`${p.pct}%`} extra={`${p.feitas} de ${p.total}`} />
        <Dado rotulo={p.saidaBase ? `Saiu da base às ${hhmm(p.saidaBase)}` : 'Saída da base'} valor={tempoDesdeSaida(p, agoraMs, historico)} />
        {s.tom === 'cliente' || s.tom === 'longe' ? (
          <div className={`rounded-2xl px-4 py-3 ${s.tom === 'longe' ? 'bg-[#fff4e5]' : 'bg-[#eef4fe]'}`}>
            <p className={`truncate text-[12px] font-medium ${COR_TOM[s.tom]}`}>{s.tom === 'longe' ? 'No cliente há mais de 1 hora' : 'No cliente agora'}{clienteAgora ? ` · ${clienteAgora}` : ''}</p>
            <p className={`text-[22px] font-semibold tabular-nums ${COR_TOM[s.tom]}`}>{s.tempo}</p>
          </div>
        ) : (
          s.tom === 'fim' && p.chegadaBase
            ? <Dado rotulo="Voltou à base às" valor={hhmm(p.chegadaBase)} />
            : <Dado rotulo={historico ? 'Situação' : 'Agora'} valor={s.tom === 'rota' ? 'Em trânsito' : s.texto} />
        )}
      </div>

      {p.ordemRota && <OrdemDaPlaca p={p} />}

      <div className="dash-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-[14px] font-semibold text-[var(--color-fg)]">Notas fiscais</h3>
            <div role="radiogroup" aria-label="Mostrar notas" className="inline-flex rounded-full bg-[var(--color-bg-subtle)] p-0.5">
              {(['todas', 'pendentes', 'entregues'] as const).map(f => (
                <button key={f} type="button" role="radio" aria-checked={filtroNf === f} onClick={() => onFiltroNf(f)}
                  className={`h-7 rounded-full px-3 text-[12px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-[var(--color-navy-700)] ${filtroNf === f ? 'bg-[var(--color-bg-elevated)] text-[var(--color-fg)] shadow-sm' : 'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]'}`}>
                  {f === 'todas' ? 'Todas' : f === 'pendentes' ? 'Pendentes' : 'Entregues'}
                </button>
              ))}
            </div>
          </div>
          <p className="text-[12px] text-[var(--color-fg-muted)]">
            {contagem('entregue')} entregues{contagem('pendente') ? `, ${contagem('pendente')} pendentes` : ''}{contagem('nao_confirmada') ? `, ${contagem('nao_confirmada')} não confirmadas` : ''}{contagem('revisar') ? `, ${contagem('revisar')} a revisar` : ''}{contagem('nao_foi') ? `, ${contagem('nao_foi')} não foi` : ''}{contagem('sem_rastreador') ? `, ${contagem('sem_rastreador')} sem rastreador` : ''}{contagem('fora_da_conta') ? `, ${contagem('fora_da_conta')} fora da conta` : ''}
          </p>
        </div>
        <ul>
          {filtrarNfs(p.nfs, filtroNf).map(n => (
            <LinhaNf key={`${n.carga}-${n.nf}`} n={n} todas={p.nfs} placa={p.placa} data={data} historico={historico} cliente={cliente} ordem={p.nfs.indexOf(n) + 1} aberta={nfAberta === n.nf} noClienteAgora={nfAgora === n.nf ? inicioAgora : null} agoraMs={agoraMs} onClick={() => onNf(n.nf)} posicao={agora?.posicao ?? null} onMudou={onMudou} />
          ))}
          {filtrarNfs(p.nfs, filtroNf).length === 0 && (
            <li className="px-5 py-8 text-center text-[13px] text-[var(--color-fg-muted)]">{filtroNf === 'pendentes' ? 'Nenhuma nota pendente nesta placa.' : 'Nenhuma nota entregue ainda nesta placa.'}</li>
          )}
        </ul>
      </div>
    </section>
  )
}

/** 12/11 (ideia da Érica): o motorista seguiu a ordem da roteirização? Lista
 *  as entregas feitas fora da sequência, na ordem em que aconteceram. */
function OrdemDaPlaca({ p }: { p: PlacaAoVivo }) {
  const o = p.ordemRota!
  const fora = p.nfs.filter(n => n.ordemRota && !n.ordemRota.naOrdem)
    .sort((a, b) => (a.chegada ?? '').localeCompare(b.chegada ?? ''))
  const ord = (x: number) => `${x}ª`
  return (
    <div className="dash-card flex flex-col gap-3 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[14px] font-semibold text-[var(--color-fg)]">Ordem da rota</h3>
        <p className="text-[13px] text-[var(--color-fg-muted)]"><strong className="text-[var(--color-fg)] tabular-nums">{o.naOrdem} de {o.entregas}</strong> entregas na sequência planejada ({o.pct.toLocaleString('pt-BR')}%)</p>
      </div>
      <span className="block h-1.5 overflow-hidden rounded-full bg-[var(--color-border)]">
        <span className="block h-full rounded-full" style={{ width: `${o.pct}%`, background: o.pct < 70 ? 'var(--color-warning)' : 'var(--color-success)' }} />
      </span>
      {(o.pulados ?? 0) > 0 && (
        <p className="rounded-xl bg-[#fdf3e3] px-3.5 py-2.5 text-[12.5px] text-[#8a4b08]">
          <strong>Pulou {o.pulados} {o.pulados === 1 ? 'cliente' : 'clientes'}</strong> que ainda não {o.pulados === 1 ? 'foi entregue' : 'foram entregues'}, no meio do que ele já fez: {o.puladosPos!.map(ord).join(', ')} da roteirização.
        </p>
      )}
      {o.invertidas ? (
        <p className="rounded-xl bg-[#fdf3e3] px-3.5 py-2.5 text-[13px] font-semibold text-[#8a4b08]">
          {o.invertidas === 1 ? 'Fez a rota de trás pra frente' : `Fez ${o.invertidas} viagens de trás pra frente`}: começou pelo último cliente da roteirização.
        </p>
      ) : null}
      {fora.length === 0 ? (
        <p className="text-[13px] text-[var(--color-fg-muted)]">Todas as entregas feitas até agora seguiram a ordem da roteirização.</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <p className="text-[12.5px] text-[var(--color-fg-muted)]">Fora da ordem: o motorista pulou estes clientes e voltou depois, ou inverteu a sequência.</p>
          <ul className="flex flex-col divide-y divide-[var(--color-border)] text-[13px]">
            {fora.map(n => (
              <li key={`${n.carga}-${n.nf}`} className="flex items-center gap-3 py-1.5">
                <span className="w-12 shrink-0 tabular-nums text-[var(--color-fg-muted)]">{n.chegada}</span>
                <span className="min-w-0 flex-1 truncate text-[var(--color-fg)]">{n.cliente || `NF ${n.nf}`}</span>
                <span className="shrink-0 tabular-nums text-[#b45309]">era a {ord(n.ordemRota!.planejada)}, foi a {ord(n.ordemRota!.real)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

/** Tempo desde a saída da base; para de contar quando a rota terminou. */
function tempoDesdeSaida(p: PlacaAoVivo, agoraMs: number, historico = false): string {
  if (!p.saidaBase) return '—'
  if (historico && !p.chegadaBase) return '—'
  const fim = (voltouABase(p) || historico) && p.chegadaBase ? Date.parse(p.chegadaBase) : agoraMs
  return relogio((fim - Date.parse(p.saidaBase)) / 1000)
}

function Dado({ rotulo, valor, extra }: { rotulo: string; valor: string; extra?: string }) {
  return (
    <div className="min-w-0">
      <p className="truncate text-[12px] text-[var(--color-fg-muted)]">{rotulo}</p>
      <p className="text-[22px] font-semibold tabular-nums text-[var(--color-fg)]">{valor} {extra && <span className="text-[13px] font-medium text-[var(--color-fg-muted)]">{extra}</span>}</p>
    </div>
  )
}

function LinhaNf({ n, todas, placa, data, historico, cliente, ordem, aberta, noClienteAgora, agoraMs, onClick, posicao, onMudou }: { n: NfAoVivo; todas: NfAoVivo[]; placa: string; data: string; historico: boolean; cliente: Cliente; ordem: number; aberta: boolean; noClienteAgora: string | null; agoraMs: number; onClick: () => void; posicao: Agora['posicao']; onMudou: () => void }) {
  const segAgora = noClienteAgora ? desde(noClienteAgora, agoraMs) : null
  const longe = segAgora != null && segAgora >= UMA_HORA
  const corPonto = segAgora != null ? (longe ? 'var(--color-warning)' : '#2a6fdb') : COR_SITUACAO[n.situacao]
  const rotulo = segAgora != null ? (longe ? 'No cliente há +1 h' : 'No cliente agora') : n.conferencia ? n.conferencia.rotulo : ROTULO_SITUACAO[n.situacao]
  const corRotulo = segAgora != null ? (longe ? 'text-[#b45309]' : 'text-[#1d4fa8]') : n.situacao === 'entregue' ? 'text-[var(--color-success)]' : n.situacao === 'nao_foi' || n.situacao === 'nao_confirmada' ? 'text-[var(--color-danger)]' : n.situacao === 'revisar' ? 'text-[#b45309]' : 'text-[var(--color-fg-muted)]'
  return (
    <li id={`nf-${n.carga}-${n.nf}`} className="scroll-mt-24 border-b border-[var(--color-border)] last:border-b-0">
      <button type="button" onClick={onClick} aria-expanded={aberta}
        className={`flex w-full items-center gap-3 px-5 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[var(--color-navy-700)] ${aberta ? 'bg-[var(--color-bg-subtle)]' : 'hover:bg-[var(--color-bg-subtle)]'}`}>
        <span className="w-6 shrink-0 text-right text-[12px] tabular-nums text-[var(--color-fg-subtle)]">{ordem}</span>
        <span className="size-2.5 shrink-0 rounded-full" style={{ background: corPonto, border: n.situacao === 'pendente' && segAgora == null ? '2px solid var(--color-border-strong)' : undefined }} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--color-fg)]">{n.cliente || 'Cliente sem nome'}</span>
        {n.ordemRota && !n.ordemRota.naOrdem && <span className="hidden shrink-0 rounded-full bg-[#fdf3e3] px-2 py-0.5 text-[11px] font-semibold text-[#8a4b08] sm:inline" title={`Planejada ${n.ordemRota.planejada}ª, feita ${n.ordemRota.real}ª`}>Fora da ordem</span>}
        <span className={`hidden shrink-0 text-[12px] font-semibold sm:inline ${corRotulo}`}>{rotulo}</span>
        <span className="w-24 shrink-0 text-right text-[12px] tabular-nums text-[var(--color-fg-muted)]">
          {segAgora != null ? relogio(segAgora) : n.chegada ? `${n.chegada}${n.tempoMin != null ? ` · ${n.tempoMin} min` : ''}` : ''}
        </span>
        <CaretDown size={13} className={`shrink-0 text-[var(--color-fg-subtle)] transition-transform ${aberta ? 'rotate-180' : ''}`} />
      </button>
      {aberta && (() => {
        const motivo = segAgora == null && n.situacao !== 'entregue' ? motivoLegivel(n.status) : null
        const temHorario = segAgora != null || n.chegada != null
        const mapa = segAgora != null && posicao?.lat != null && posicao.lng != null
          ? { lat: posicao.lat, lng: posicao.lng, texto: 'Ver o caminhão no mapa' }
          : n.lat != null && n.lng != null ? { lat: n.lat, lng: n.lng, texto: 'Ver endereço no mapa' } : null
        return (
          <div className="flex flex-col gap-3 px-5 pb-4 pl-[60px] text-[13px]">
            {motivo && (
              <div className={`rounded-xl px-3.5 py-2.5 ${n.situacao === 'nao_foi' || n.situacao === 'nao_confirmada' ? 'bg-[#fdecec] text-[#a61b1b]' : n.situacao === 'revisar' ? 'bg-[#fdf3e3] text-[#8a4b08]' : 'bg-[var(--color-bg-subtle)] text-[var(--color-fg)]'}`}>
                <p className="font-semibold leading-snug">{motivo.motivo}</p>
                {motivo.acao && <p className="mt-0.5 text-[12px] opacity-80">{motivo.acao}</p>}
              </div>
            )}
            {n.investigacao && segAgora == null && (
              <p className="leading-relaxed text-[var(--color-fg)]"><span className="font-semibold">GPS: {ROTULO_INVESTIGACAO[n.investigacao.categoria].titulo.toLowerCase()}.</span> {fraseInvestigacao(n.investigacao)}{n.investigacao.distM != null ? ` ${ROTULO_INVESTIGACAO[n.investigacao.categoria].dica}` : ''}</p>
            )}
            <p className="leading-relaxed text-[var(--color-fg-muted)]">NF {n.nf}, carga {n.carga}. {enderecoLimpo(n.endereco)}</p>
            {n.ordemRota && (
              <p className={`leading-relaxed ${n.ordemRota.naOrdem ? 'text-[var(--color-fg-muted)]' : 'font-semibold text-[#8a4b08]'}`}>
                Ordem da rota: era a {n.ordemRota.planejada}ª entrega{n.ordemRota.previsao ? ` (previsão ${n.ordemRota.previsao})` : ''}, foi feita como {n.ordemRota.real}ª{n.ordemRota.naOrdem ? ', na sequência.' : ' — fora da ordem.'}
              </p>
            )}
            {/* 09/11: confirmar a entrega aqui mesmo (vale na hora). */}
            {segAgora == null && <ConfirmarNf n={n} cliente={cliente} data={data} onMudou={onMudou} />}
            {temHorario && (
              <div className="grid grid-cols-3 gap-x-6">
                <Mini rotulo="Chegou" valor={segAgora != null ? hhmm(noClienteAgora) : n.chegada ?? '—'} />
                <Mini rotulo="Saiu" valor={segAgora != null ? 'Ainda está lá' : n.saida ?? '—'} />
                <Mini rotulo="Tempo no cliente" valor={segAgora != null ? relogio(segAgora) : n.tempoMin != null ? `${n.tempoMin} min` : '—'} destaque={segAgora != null} longe={longe} />
              </div>
            )}
            {mostraVerNoMonitoramento(placa) && (
              <div>
                <Link href={linkMonitoramento(n, todas, placa, data, historico, cliente)}
                  className="inline-flex h-9 items-center gap-2 rounded-full bg-[var(--color-navy-700)] px-4 text-[12.5px] font-semibold text-white transition hover:bg-[var(--color-navy-800)] active:scale-[0.98]">
                  <MapTrifold size={15} weight="bold" />Ver no monitoramento
                </Link>
              </div>
            )}
            {(segAgora != null || mapa) && (
              <p className="text-[12px] text-[var(--color-fg-muted)]">
                {segAgora != null && 'Chegou agora. Entra como entregue no próximo cálculo do KPI se a parada se confirmar.'}
                {mapa && (
                  <a className={`${segAgora != null ? 'ml-2 ' : ''}inline-flex items-center gap-1 font-medium text-[var(--color-navy-700)] underline-offset-2 hover:underline`} href={`https://www.google.com/maps?q=${mapa.lat},${mapa.lng}`} target="_blank" rel="noreferrer"><MapPin size={13} />{mapa.texto}</a>
                )}
              </p>
            )}
          </div>
        )
      })()}
    </li>
  )
}

function Mini({ rotulo, valor, destaque, longe, titulo }: { rotulo: string; valor: string; destaque?: boolean; longe?: boolean; titulo?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[12px] text-[var(--color-fg-muted)]">{rotulo}</p>
      <p title={titulo} className={`truncate font-semibold tabular-nums ${destaque ? (longe ? 'text-[#b45309]' : 'text-[#1d4fa8]') : 'text-[var(--color-fg)]'}`}>{valor}</p>
    </div>
  )
}

/** Carro trocado sem aviso (06/10): o carro da escala não passou na carga e
 *  outro parou na maioria dos endereços. F1-02: troca mútua e carga absorvida;
 *  F1-03: carga do pão sem placa; F1-04: placa fora da frota/troca recorrente.
 *  A operação confirma; nada é trocado sozinho. */
function TrocasSugeridas({ cliente, sugestoes, onConfirmada }: { cliente: Cliente; sugestoes: SugestaoTroca[]; onConfirmada: () => void }) {
  const nomeCarga = cliente === 'rioquality' ? 'Romaneio' : 'Carga'
  const [enviando, setEnviando] = useState<string | null>(null)
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null)
  // Placa digitada por carga (opcional): vale no lugar da sugerida; vazio mantém a sugestão.
  const [digitadas, setDigitadas] = useState<Record<string, string>>({})
  async function confirmar(s: SugestaoTroca) {
    setEnviando(s.carga); setAviso(null)
    try {
      const r = await fetch('/api/kpi/ao-vivo/troca', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...corpoSugestao(s, undefined, digitadas[s.carga]), cliente }) })
      if (!r.ok) { setAviso({ ok: false, texto: `Não deu pra trocar: ${await r.text()}` }); return }
      // F1-05: monitoramento que não moveu nada aparece como erro, não "registrada".
      setAviso(mensagemDaTroca(await r.json() as RespostaTroca))
      onConfirmada()
    } finally { setEnviando(null) }
  }
  return (
    <section className="flex flex-col gap-2 rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-4 py-3">
      <p className="inline-flex items-center gap-2 text-[13px] font-semibold text-[var(--color-fg)]">
        <ArrowsLeftRight size={16} weight="bold" />{sugestoes.length === 1 ? 'Carro trocado?' : `${sugestoes.length} cargas com carro trocado?`}
      </p>
      <ul className="flex flex-col gap-1.5">
        {sugestoes.map(s => (
          <li key={s.carga} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-[var(--color-fg-muted)]">
            <span>{textoSugestao(s, nomeCarga)}</span>
            <input value={digitadas[s.carga] ?? ''} onChange={e => setDigitadas(d => ({ ...d, [s.carga]: e.target.value }))} placeholder="ou digite a placa" maxLength={8} aria-label={`Outra placa para ${nomeCarga.toLowerCase()} ${s.carga}`}
              onKeyDown={e => { if (e.key === 'Enter' && enviando == null) void confirmar(s) }}
              className="h-8 w-[130px] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 text-[12.5px] uppercase text-[var(--color-fg)]" />
            <button type="button" disabled={enviando != null} onClick={() => confirmar(s)}
              className="inline-flex h-8 items-center rounded-full bg-[var(--color-navy-700)] px-3.5 text-[12.5px] font-semibold text-white transition hover:bg-[var(--color-navy-800)] disabled:opacity-50">
              {enviando === s.carga ? 'Trocando…' : (digitadas[s.carga] ?? '').trim() ? `Confirmar ${(digitadas[s.carga] ?? '').trim().toUpperCase()}` : s.modo === 'mutua' ? `Confirmar troca ${s.placaEscala} ↔ ${s.placaSugerida}` : `Confirmar ${s.placaSugerida}`}
            </button>
          </li>
        ))}
      </ul>
      {aviso && <p role={aviso.ok ? undefined : 'alert'} className={`text-[12.5px] ${aviso.ok ? 'text-[var(--color-fg-muted)]' : 'font-semibold text-[var(--color-danger)]'}`}>{aviso.texto}</p>}
    </section>
  )
}

/** Campo manual "redirecionar carga pra outra placa" (08/10, ideia do cliente):
 *  a operação escolhe a carga e digita a placa que de fato rodou -- pode ser um
 *  carro fora da escala. A placa de antes fica sem as notas e a nova aparece com
 *  elas, no KPI e no Ao vivo. Voltar pra placa da escala desfaz. */
const MODOS_TROCA: { modo: ModoTroca; rotulo: string; dica: string }[] = [
  { modo: 'redirecionar', rotulo: 'Redirecionar carga', dica: 'Uma carga da placa escolhida passa a ser de outra placa. Pra desfazer, escolha a carga e digite a placa original.' },
  { modo: 'mutua', rotulo: 'Troca mútua (A↔B)', dica: 'Dois carros trocaram a carga entre si: tudo da placa A vai pra B e tudo da B vai pra A, de uma vez.' },
  { modo: 'substituir', rotulo: 'Substituir placa', dica: 'A placa A não saiu: toda a carga dela passa pra placa B.' },
]

function RedirecionarCarga({ cliente, placas, onConfirmada }: { cliente: Cliente; placas: PlacaAoVivo[]; onConfirmada: () => void }) {
  // 24/11: na Rio Quality a "carga" é o romaneio do dia.
  const nomeCarga = cliente === 'rioquality' ? 'Romaneio' : 'Carga'
  const opcoes = placas.flatMap(p => p.cargas.map(c => ({ carga: c, placa: p.placa })))
  const listaPlacas = [...new Set(placas.map(p => p.placa))]
  const [modo, setModo] = useState<ModoTroca>('redirecionar')
  const [carga, setCarga] = useState('')
  const [placaA, setPlacaA] = useState('')
  const [placaB, setPlacaB] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [aviso, setAviso] = useState<string | null>(null)
  // F1-05: falha no monitoramento (pontos=0 com notas) fica em vermelho.
  const [avisoErro, setAvisoErro] = useState(false)
  // 18/11 (Ana: "são muitas placas"): digitar a placa ou a carga filtra a
  // lista; se sobrar uma só opção, ela já fica escolhida.
  const [filtro, setFiltro] = useState('')
  const norm = (t: string) => t.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const f = norm(filtro)
  const opcoesF = f ? opcoes.filter(o => norm(o.placa).includes(f) || norm(o.carga).includes(f)) : opcoes
  const placasF = f ? listaPlacas.filter(p => norm(p).includes(f)) : listaPlacas
  useEffect(() => {
    if (!f) return
    if (modo === 'redirecionar' && opcoesF.length === 1) setCarga(opcoesF[0].carga)
    if (modo !== 'redirecionar' && placasF.length === 1) setPlacaA(placasF[0])
  }, [f, modo]) // eslint-disable-line react-hooks/exhaustive-deps
  const sel = opcoes.find(o => o.carga === carga)
  const dica = MODOS_TROCA.find(m => m.modo === modo)?.dica ?? ''

  async function trocar() {
    const entrada = modo === 'redirecionar'
      ? { carga, placaA: sel?.placa, placaB }
      : { placaA, placaB }
    const payload = montarPayloadTroca(modo, entrada)
    if ('erro' in payload) { setAviso(payload.erro); setAvisoErro(true); return }
    setEnviando(true); setAviso(null); setAvisoErro(false)
    try {
      const r = await fetch('/api/kpi/ao-vivo/troca', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...payload, cliente }) })
      if (!r.ok) { setAviso(`Não deu pra trocar: ${await r.text()}`); setAvisoErro(true); return }
      const j = (await r.json()) as { acao?: string; placaReal?: string; monitoramento?: { ok: boolean; erro?: string }; movimentos?: { de: string; para: string; semNotas?: boolean; monitoramento: { ok: boolean; erro?: string } }[] }
      setAvisoErro(mensagemDaTroca(j).ok === false)
      if (modo === 'redirecionar') {
        setAviso(`${j.acao === 'desfazer' ? 'Troca desfeita' : `${nomeCarga} redirecionad${cliente === 'rioquality' ? 'o' : 'a'}`}: ${nomeCarga.toLowerCase()} ${carga} agora é do ${j.placaReal ?? placaB.trim().toUpperCase()}. O KPI recalcula em instantes.${j.monitoramento && !j.monitoramento.ok ? ` Monitoramento não atualizou (${j.monitoramento.erro}).` : ''}`)
      } else {
        const falhas = (j.movimentos ?? []).filter(m => !m.monitoramento.ok || m.semNotas)
        setAviso(`${modo === 'mutua' ? 'Troca mútua feita' : 'Placa substituída'}. O KPI recalcula em instantes.${falhas.length ? ` Atenção no monitoramento: ${falhas.map(m => `${m.de}→${m.para}${m.semNotas ? ' (sem notas no romaneio)' : ` (${m.monitoramento.erro})`}`).join(', ')}.` : ''}`)
      }
      setCarga(''); setPlacaA(''); setPlacaB(''); setFiltro('')
      onConfirmada()
    } finally { setEnviando(false) }
  }
  return (
    <details id="trocar-carga" className="group rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-elevated)]">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-[13px] font-semibold text-[var(--color-fg)] [&::-webkit-details-marker]:hidden">
        <ArrowsLeftRight size={16} weight="bold" />Trocar carga entre placas
        <CaretDown size={13} className="ml-auto shrink-0 text-[var(--color-fg-muted)] transition-transform group-open:rotate-180" />
      </summary>
      <div className="flex flex-col gap-3 border-t border-[var(--color-border)] px-4 py-4">
        <div className="flex flex-wrap gap-2">
          {MODOS_TROCA.map(m => (
            <button key={m.modo} type="button" onClick={() => { setModo(m.modo); setAviso(null) }}
              className={`inline-flex h-8 items-center rounded-full px-3 text-[12.5px] font-semibold transition ${modo === m.modo ? 'bg-[var(--color-navy-700)] text-white' : 'border border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-fg)] hover:bg-[var(--color-bg-elevated)]'}`}>
              {m.rotulo}
            </button>
          ))}
        </div>
        <p className="text-[12.5px] text-[var(--color-fg-muted)]">{dica}</p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-[12px] text-[var(--color-fg-muted)]">Buscar placa ou {nomeCarga.toLowerCase()}
            <input value={filtro} onChange={e => setFiltro(e.target.value)} placeholder="ex.: 1J86 ou 102683" maxLength={10} aria-label={`Buscar placa ou ${nomeCarga.toLowerCase()}`}
              className="h-9 w-[160px] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 text-[13px] uppercase text-[var(--color-fg)]" />
          </label>
          {modo === 'redirecionar' ? (
            <label className="flex flex-col gap-1 text-[12px] text-[var(--color-fg-muted)]">{nomeCarga}{f ? ` (${opcoesF.length} de ${opcoes.length})` : ''}
              <select value={carga} onChange={e => setCarga(e.target.value)} className="h-9 min-w-[220px] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 text-[13px] text-[var(--color-fg)]">
                <option value="">{f && opcoesF.length === 0 ? `Nenhum${cliente === 'rioquality' ? '' : 'a'} ${nomeCarga.toLowerCase()} com isso` : `Escolha ${cliente === 'rioquality' ? 'o' : 'a'} ${nomeCarga.toLowerCase()}`}</option>
                {sel && !opcoesF.includes(sel) && <option value={sel.carga}>{nomeCarga} {sel.carga} — {sel.placa}</option>}
                {opcoesF.map(o => <option key={`${o.carga}-${o.placa}`} value={o.carga}>{nomeCarga} {o.carga} — {o.placa}</option>)}
              </select>
            </label>
          ) : (
            <label className="flex flex-col gap-1 text-[12px] text-[var(--color-fg-muted)]">Placa A (da escala)
              <select value={placaA} onChange={e => setPlacaA(e.target.value)} className="h-9 min-w-[160px] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 text-[13px] text-[var(--color-fg)]">
                <option value="">{f && placasF.length === 0 ? 'Nenhuma placa com isso' : 'Escolha a placa'}</option>
                {placaA && !placasF.includes(placaA) && <option value={placaA}>{placaA}</option>}
                {placasF.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
            </label>
          )}
          <label className="flex flex-col gap-1 text-[12px] text-[var(--color-fg-muted)]">{modo === 'redirecionar' ? `Placa que fez ${cliente === 'rioquality' ? 'o romaneio' : 'a carga'}` : 'Placa B'}
            <input value={placaB} onChange={e => setPlacaB(e.target.value)} placeholder="ex.: RBI1J86 ou 1J86" maxLength={8} list="placas-troca" onKeyDown={e => { if (e.key === 'Enter') void trocar() }}
              className="h-9 w-[150px] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 text-[13px] uppercase text-[var(--color-fg)]" />
            <datalist id="placas-troca">{listaPlacas.map(p => <option key={p} value={p} />)}</datalist>
          </label>
          <button type="button" disabled={enviando} onClick={() => void trocar()}
            className="inline-flex h-9 items-center rounded-full bg-[var(--color-navy-700)] px-4 text-[13px] font-semibold text-white transition hover:bg-[var(--color-navy-800)] disabled:opacity-50">
            {enviando ? 'Trocando…' : 'Confirmar'}
          </button>
        </div>
        {aviso && <p role={avisoErro ? 'alert' : undefined} className={`text-[12.5px] ${avisoErro ? 'font-semibold text-[var(--color-danger)]' : 'text-[var(--color-fg-muted)]'}`}>{aviso}</p>}
      </div>
    </details>
  )
}

/** Investigação das não entregues (06/10): a parada mais perto de cada cliente
 *  no dia, agrupada. Pendentes (rota rodando) ficam de fora até fechar. */
function InvestigacaoNaoEntregues({ placas, onPlaca }: { placas: PlacaAoVivo[]; onPlaca: (placa: string) => void }) {
  const r = resumirInvestigacao(placas)
  if (r.total === 0) return null
  const cats = CATEGORIAS_INVESTIGACAO.filter(c => r.porCategoria[c])
  return (
    <details className="group rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-elevated)]">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-[13px] text-[var(--color-fg-muted)] [&::-webkit-details-marker]:hidden">
        <span className="inline-flex items-center gap-2 font-semibold text-[var(--color-fg)]"><MagnifyingGlass size={16} weight="bold" />{r.total === 1 ? '1 nota não entregue' : `${r.total.toLocaleString('pt-BR')} notas não entregues`}: onde o caminhão estava</span>
        <CaretDown size={13} className="ml-auto shrink-0 transition-transform group-open:rotate-180" />
        <span className="flex w-full flex-wrap gap-2 pt-1">
          {GRUPOS_INVESTIGACAO.map(g => {
            const n = g.categorias.reduce((a, c) => a + (r.porCategoria[c] ?? 0), 0)
            if (!n) return null
            const partes = g.categorias.filter(c => r.porCategoria[c]).map(c => `${r.porCategoria[c]} ${rotuloCurto(c)}`)
            return (
              <span key={g.chave} title={g.dica} className={`inline-flex items-baseline gap-1.5 rounded-xl border px-3 py-1.5 ${g.chave === 'conferir' ? 'border-[var(--color-warning)]/40 bg-[var(--color-warning-soft)]' : g.chave === 'nao_foi' ? 'border-[var(--color-danger)]/30 bg-[var(--color-danger-soft)]' : 'border-[var(--color-border)] bg-[var(--color-bg)]'}`}>
                <b className="tabular-nums text-[14px] text-[var(--color-fg)]">{n}</b>
                <span className="font-semibold text-[var(--color-fg)]">{g.titulo}</span>
                <span className="text-[12px] text-[var(--color-fg-muted)]">· {partes.join(', ')}</span>
              </span>
            )
          })}
        </span>
        {r.aguardando > 0 && <span className="w-full text-[12px]">Mais {r.aguardando.toLocaleString('pt-BR')} {r.aguardando === 1 ? 'nota ainda em rota: entra' : 'notas ainda em rota: entram'} aqui quando a rota fechar.</span>}
      </summary>
      <div className="flex flex-col gap-4 border-t border-[var(--color-border)] px-4 py-4">
        <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
          {cats.map(c => (
            <li key={c} className="text-[13px]">
              <p className="font-semibold text-[var(--color-fg)]"><span className="tabular-nums">{r.porCategoria[c]}</span> {ROTULO_INVESTIGACAO[c].titulo}</p>
              <p className="text-[12px] text-[var(--color-fg-muted)]">{ROTULO_INVESTIGACAO[c].dica}</p>
            </li>
          ))}
        </ul>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-[12.5px]">
            <thead className="text-[12px] text-[var(--color-fg-muted)]">
              <tr><th className="py-1.5 pr-3 font-medium">Placa</th><th className="py-1.5 pr-3 text-right font-medium">Não entregues</th>{cats.map(c => <th key={c} className="py-1.5 pr-3 text-right font-medium">{ROTULO_INVESTIGACAO[c].titulo.replace(/ \(.*\)$/, '')}</th>)}</tr>
            </thead>
            <tbody>
              {r.placas.map(p => (
                <tr key={p.placa} className="border-t border-[var(--color-border)]">
                  <td className="py-1.5 pr-3"><button type="button" onClick={() => onPlaca(p.placa)} className="font-semibold text-[var(--color-fg)] underline decoration-[var(--color-border-strong)] underline-offset-2 hover:decoration-[var(--color-fg)]">{p.placa}</button></td>
                  <td className="py-1.5 pr-3 text-right font-semibold tabular-nums text-[var(--color-fg)]">{p.naoEntregues}</td>
                  {cats.map(c => <td key={c} className="py-1.5 pr-3 text-right tabular-nums text-[var(--color-fg-muted)]">{p.porCategoria[c] ?? ''}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </details>
  )
}
