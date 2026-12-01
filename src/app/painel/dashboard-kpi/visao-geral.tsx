'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  ArrowDown, ArrowUp, Truck, Package, Storefront, Path, Timer, Clock, HourglassMedium, SunHorizon,
  MagnifyingGlass, CaretUpDown, UploadSimple, DownloadSimple, CaretRight, LinkSimple, Check,
} from '@phosphor-icons/react/dist/ssr'
import type { Icon as PhosphorIcon } from '@phosphor-icons/react'
import { LinhaTaxa, Colunas } from './graficos'
import type { ClienteDash, DiaKpi } from '@/lib/kpi-romaneio/dashboard-kpis'
import {
  agregar, kmPorDia, intervalo, intervaloAnterior, somarDias, hoje, dataCurta, dataLonga,
  fmtPct, fmtInt, fmtKm, fmtDur, tom, COR_TOM, agregarPor, pioresRecorrentes, type Periodo, type Agregado, type PlacaAgg,
} from './calculos'
import { SeletorVisao, PioresRecorrentes, TabelaGrupos, type Visao } from './grupos'
import { PlacaDrawer } from './placa-drawer'
import { FechamentoOfertas } from './fechamento-ofertas'
import { metaDoCliente } from '@/lib/kpi/metas'
import { SecaoOrdemRota, useOrdemRota, normPlaca, META_ORDEM } from './ordem-rota-dash'
import type { OrdemDashboard } from '@/lib/kpi-romaneio/relatorio-ordem-rota'
import { HorariosETempo, RankingLojas, TempoPorDia, fmtHora, type DadosLojas } from './lojas'

const ANO = Number(hoje().slice(0, 4))
const ANOS = [ANO, ANO - 1, ANO - 2].map(String)

const CTRL = 'h-9 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-3 text-[13px] text-[var(--color-fg)] outline-none transition-colors hover:border-[var(--color-border-strong)] focus:border-[var(--color-accent)] [color-scheme:light] dark:[color-scheme:dark]'

// 04/11: o dashboard é do cliente -- nada de cartão de conferência interna
// (A revisar, Sem rastreador, Não foi ao cliente); isso fica no Ao vivo.
export function VisaoGeral({ cliente, dataInicial, podeInserir, onInserir, link }: {
  cliente: ClienteDash
  dataInicial?: string
  podeInserir: boolean
  onInserir?: () => void
  /** 25/11: Dashboard compartilhado -- travado no período do link, sem login. */
  link?: { token: string; de: string; ate: string }
}) {
  const [periodo, setPeriodo] = useState<Periodo>(link ? (link.de === link.ate ? 'dia' : 'custom') : dataInicial ? 'dia' : 'mes')
  const [data, setData] = useState(link?.de ?? dataInicial ?? hoje())
  const [de, setDe] = useState(link?.de ?? somarDias(hoje(), -13))
  const [ate, setAte] = useState(link?.ate ?? hoje())
  // Com link, toda leitura leva o token e não busca o período anterior (fica
  // só o que foi compartilhado; sem as setas de comparação).
  const sufixo = link ? `&link=${link.token}` : ''
  const [dias, setDias] = useState<DiaKpi[] | null>(null)
  const [anteriores, setAnteriores] = useState<DiaKpi[]>([])
  const [lojas, setLojas] = useState<{ atual: DadosLojas; anterior: DadosLojas | null } | null>(null)
  const [erro, setErro] = useState(false)
  const [tentativa, setTentativa] = useState(0)
  const [placaAberta, setPlacaAberta] = useState<PlacaAgg | null>(null)

  const faixa = useMemo(() => intervalo(periodo, data, de, ate), [periodo, data, de, ate])
  // F3-02 (D-01): meta do cliente (Nutry 97, RQ 93), não mais o 95 fixo.
  const meta = metaDoCliente(cliente)

  useEffect(() => {
    let vivo = true
    setDias(null); setErro(false)
    const [aDe, aAte] = intervaloAnterior(faixa)
    const q = (x: string, y: string) => fetch(`/api/dashboard-kpi?cliente=${cliente}&de=${x}&ate=${y}${sufixo}`).then(r => { if (!r.ok) throw new Error(); return r.json() })
    Promise.all([q(faixa[0], faixa[1]), sufixo ? { dias: [] } : q(aDe, aAte)])
      .then(([a, b]) => { if (vivo) { setDias(a.dias); setAnteriores(b.dias) } })
      .catch(() => { if (vivo) setErro(true) })
    return () => { vivo = false }
  }, [cliente, faixa, tentativa, sufixo])

  // Lojas/tempo na loja: à parte e sem travar a tela (falhou = some a seção).
  useEffect(() => {
    let vivo = true
    setLojas(null)
    const [aDe, aAte] = intervaloAnterior(faixa)
    const q = (x: string, y: string) => fetch(`/api/dashboard-kpi/lojas?cliente=${cliente}&de=${x}&ate=${y}${sufixo}`).then(r => (r.ok ? r.json() as Promise<DadosLojas> : null))
    Promise.all([q(faixa[0], faixa[1]), sufixo ? null : q(aDe, aAte).catch(() => null)])
      .then(([a, b]) => { if (vivo && a) setLojas({ atual: a, anterior: b }) })
      .catch(() => {})
    return () => { vivo = false }
  }, [cliente, faixa, tentativa, sufixo])

  // 16/11: ordem da rota (só Rio Quality, períodos de até 62 dias).
  const ordem = useOrdemRota(cliente, faixa[0], faixa[1], tentativa, sufixo)

  const ag = useMemo(() => (dias ? agregar(dias) : null), [dias])
  const agAnt = useMemo(() => (anteriores.length ? agregar(anteriores) : null), [anteriores])

  return (
    <div className="space-y-6">
      {/* Barra de período (mesma da Benassi) */}
      <div className="sticky top-14 z-20 -mx-5 flex flex-wrap items-center gap-2.5 border-b border-[var(--color-border)] bg-[var(--color-bg)]/85 px-5 py-2.5 backdrop-blur sm:-mx-8 sm:px-8">
        {!link && <>
        <div className="inline-flex h-9 items-center rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-0.5 shadow-soft">
          {(['dia', 'semana', 'mes', 'ano', 'custom'] as Periodo[]).map(p => (
            <button
              key={p} type="button" onClick={() => setPeriodo(p)}
              className={`h-8 rounded-[var(--radius-sm)] px-3.5 text-[12px] font-medium capitalize transition-[background-color,color,transform] duration-150 active:scale-[0.97] ${periodo === p ? 'bg-[var(--color-accent)] text-[var(--color-accent-fg)] shadow-soft' : 'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]'}`}
            >{p === 'mes' ? 'Mês' : p === 'ano' ? 'Ano' : p === 'custom' ? 'Período' : p}</button>
          ))}
        </div>
        {periodo === 'custom' ? (
          <div className="flex items-center gap-1.5">
            <input type="date" value={de} max={ate} onChange={e => setDe(e.target.value)} className={CTRL} />
            <span className="text-[12px] text-[var(--color-fg-subtle)]">até</span>
            <input type="date" value={ate} min={de} onChange={e => setAte(e.target.value)} className={CTRL} />
          </div>
        ) : periodo === 'ano' ? (
          <select value={data.slice(0, 4)} onChange={e => setData(`${e.target.value}-01-01`)} className={CTRL}>
            {ANOS.map(a => <option key={a} value={a}>{a}</option>)}
          </select>
        ) : periodo === 'mes' ? (
          <input type="month" value={data.slice(0, 7)} onChange={e => setData(`${e.target.value}-01`)} className={CTRL} />
        ) : (
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => setData(somarDias(data, periodo === 'semana' ? -7 : -1))} aria-label="Anterior"
              className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-elevated)] text-[16px] text-[var(--color-fg-muted)] shadow-soft transition active:scale-95 hover:text-[var(--color-fg)]">‹</button>
            <input type="date" value={data} max={hoje()} onChange={e => setData(e.target.value)} className={CTRL} />
            <button type="button" onClick={() => setData(somarDias(data, periodo === 'semana' ? 7 : 1))} aria-label="Próximo" disabled={data >= hoje()}
              className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-elevated)] text-[16px] text-[var(--color-fg-muted)] shadow-soft transition active:scale-95 hover:text-[var(--color-fg)] disabled:pointer-events-none disabled:opacity-40">›</button>
          </div>
        )}
        </>}
        <span className={link ? 'text-[14px] font-semibold text-[var(--color-fg)]' : 'text-numeric text-[12px] text-[var(--color-fg-subtle)]'}>
          {periodo === 'dia' ? dataLonga(faixa[0]) : `${dataCurta(faixa[0])} → ${dataCurta(faixa[1])}`}
        </span>
        {!link && podeInserir && <CompartilharPeriodo key={`${cliente}-${faixa[0]}-${faixa[1]}`} cliente={cliente} de={faixa[0]} ate={faixa[1]} />}
        {!link && periodo === 'dia' && dias?.length === 1 && (
          <a href={`/api/dashboard-kpi/arquivo?cliente=${cliente}&data=${faixa[0]}`}
            className={`${podeInserir ? "" : "ml-auto "}inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-3.5 text-[12px] font-medium text-[var(--color-fg)] shadow-soft transition hover:border-[var(--color-accent)] active:scale-[0.97]`}>
            <DownloadSimple size={14} weight="bold" /> Baixar planilha do dia
          </a>
        )}
      </div>

      {/* F3-01: fechamento das 00:30 diferente do Dashboard (só quem insere KPI). */}
      {podeInserir && <FechamentoOfertas cliente={cliente} de={faixa[0]} ate={faixa[1]} recarregar={tentativa} onTrocou={() => setTentativa(t => t + 1)} />}

      {erro ? (
        <div className="dash-card flex flex-col items-center gap-3 py-14 text-center">
          <p className="text-[14px] text-[var(--color-fg-muted)]">Não consegui carregar os dados.</p>
          <button type="button" onClick={() => setTentativa(t => t + 1)} className="rounded-full border border-[var(--color-border)] px-4 py-1.5 text-[13px] font-medium">Tentar de novo</button>
        </div>
      ) : !ag ? <Esqueleto /> : ag.dias.length === 0 ? (
        <div className="dash-card flex flex-col items-center px-6 py-16 text-center">
          <span className="dash-icone mb-4" style={{ ['--dash-tom' as string]: '#1f3864' }}><UploadSimple size={18} weight="bold" /></span>
          <p className="text-[17px] font-semibold text-[var(--color-fg)]">Nenhum KPI inserido {periodo === 'dia' ? 'neste dia' : 'neste período'}</p>
          <p className="mt-1.5 max-w-md text-[13px] text-[var(--color-fg-muted)]">O dashboard analisa os KPIs que forem inseridos. Insira a planilha do KPI e os números aparecem aqui.</p>
          {podeInserir && onInserir && (
            <button type="button" onClick={onInserir} className="mt-5 inline-flex h-10 items-center gap-2 rounded-full bg-[var(--color-navy-700)] px-5 text-[13px] font-semibold text-white transition hover:bg-[var(--color-navy-800)] active:scale-[0.97]">
              <UploadSimple size={16} weight="bold" /> Inserir KPI
            </button>
          )}
        </div>
      ) : (
        <Conteudo meta={meta} ag={ag} agAnt={agAnt} lojas={lojas} periodo={periodo} onPlaca={setPlacaAberta} podeInserir={podeInserir} ordem={ordem} />
      )}

      {placaAberta && ag && (
        <PlacaDrawer cliente={cliente} sufixo={sufixo} placa={placaAberta} dias={ag.dias} onFechar={() => setPlacaAberta(null)} ordem={ordem?.viagens.filter(v => normPlaca(v.placa) === normPlaca(placaAberta.placa)) ?? []} />
      )}
    </div>
  )
}

// 25/11: gera o link do Dashboard só deste dia/período e copia.
function CompartilharPeriodo({ cliente, de, ate }: { cliente: ClienteDash; de: string; ate: string }) {
  const [estado, setEstado] = useState<'livre' | 'gerando' | 'copiado' | 'erro'>('livre')
  const [url, setUrl] = useState<string | null>(null)
  const gerar = async () => {
    setEstado('gerando')
    try {
      const r = await fetch('/api/dashboard-kpi/link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cliente, de, ate }) })
      if (!r.ok) throw new Error(await r.text())
      const u = `${window.location.origin}/compartilhado/${(await r.json()).token}`
      setUrl(u)
      await navigator.clipboard.writeText(u).then(() => setEstado('copiado'), () => setEstado('livre'))
    } catch { setEstado('erro') }
  }
  return (
    <div className="ml-auto flex items-center gap-2">
      {url && <input readOnly value={url} onFocus={e => e.currentTarget.select()} aria-label="Link do período" className={`${CTRL} w-[min(60vw,300px)] text-[12px]`} />}
      <button type="button" onClick={gerar} disabled={estado === 'gerando'}
        title="Gera um link sem login que mostra só este período"
        className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-3.5 text-[12px] font-medium text-[var(--color-fg)] shadow-soft transition hover:border-[var(--color-accent)] active:scale-[0.97] disabled:opacity-60">
        {estado === 'copiado' ? <Check size={14} weight="bold" /> : <LinkSimple size={14} weight="bold" />}
        {estado === 'gerando' ? 'Gerando…' : estado === 'copiado' ? 'Link copiado' : estado === 'erro' ? 'Erro, tentar de novo' : 'Compartilhar este período'}
      </button>
    </div>
  )
}

function Esqueleto() {
  return (
    <div className="space-y-5">
      <div className="h-[190px] animate-pulse rounded-[24px] bg-[var(--color-bg-subtle)]" />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-[128px] animate-pulse rounded-[20px] bg-[var(--color-bg-subtle)]" />)}
      </div>
      <div className="h-[320px] animate-pulse rounded-[20px] bg-[var(--color-bg-subtle)]" />
    </div>
  )
}

function Delta({ atual, anterior, inverso, suf = ' pts', casas = 1 }: { atual: number | null; anterior: number | null | undefined; inverso?: boolean; suf?: string; casas?: number }) {
  if (atual == null || anterior == null) return null
  const d = atual - anterior
  if (Math.abs(d) < 10 ** -casas / 2) return <span className="text-[12px] text-[var(--color-fg-subtle)]">igual ao anterior</span>
  const bom = inverso ? d < 0 : d > 0
  return (
    <span className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[12px] font-semibold ${bom ? 'bg-[var(--color-success-soft)] text-[var(--color-success)]' : 'bg-[var(--color-danger-soft)] text-[var(--color-danger)]'}`}>
      {d > 0 ? <ArrowUp size={11} weight="bold" /> : <ArrowDown size={11} weight="bold" />}
      {Math.abs(d).toLocaleString('pt-BR', { maximumFractionDigits: casas })}{suf}
    </span>
  )
}

function Conteudo({ ag, agAnt, lojas, periodo, meta, onPlaca, podeInserir, ordem }: { ag: Agregado; agAnt: Agregado | null; lojas: { atual: DadosLojas; anterior: DadosLojas | null } | null; periodo: Periodo; meta: number; onPlaca: (p: PlacaAgg) => void; podeInserir: boolean; ordem: OrdemDashboard | null }) {
  const umDia = periodo === 'dia'
  const serieComp = ag.serie.filter(s => !s.parcial)
  const lj = lojas?.atual ?? null
  const ljAnt = lojas?.anterior ?? null
  // Total (NFs, lojas, KM) só compara com período do mesmo tamanho: mês em
  // andamento contra o mês anterior inteiro dava "-46 mil" em vermelho.
  const mesmoTamanho = agAnt != null && agAnt.diasCompletos === ag.diasCompletos
  return (
    <div className="space-y-6">
      {podeInserir && ag.diasParciais > 0 && (
        <div className="flex items-center gap-2 rounded-2xl border border-[var(--color-warning)]/30 bg-[var(--color-warning-soft)] px-4 py-3 text-[13px] text-[var(--color-warning-soft-fg)]">
          <span className="size-2 animate-pulse rounded-full bg-[var(--color-warning)]" />
          {ag.diasParciais === 1 ? '1 KPI inserido foi gerado' : `${ag.diasParciais} KPIs inseridos foram gerados`} com a rota ainda em andamento — {umDia ? 'os números deste dia são parciais' : 'fica fora dos totais e médias'}. Insira o KPI do dia fechado para substituir.
        </div>
      )}

      <Hero ag={ag} agAnt={agAnt} umDia={umDia} meta={meta} />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile i={0} Icone={Package} cor="#2a78d6" rotulo="NFs entregues" valor={fmtInt(ag.entregues)} sub={`de ${fmtInt(ag.nfsNaConta)} na conta`} delta={<Delta atual={ag.entregues} anterior={mesmoTamanho ? agAnt?.entregues : null} suf="" casas={0} />} />
        <Tile i={1} Icone={Storefront} cor="#1f3864" rotulo="Lojas atendidas" valor={lj ? fmtInt(lj.lojasAtendidas) : '…'} sub={umDia ? 'Clientes diferentes no dia' : 'Clientes diferentes no período'} delta={<Delta atual={lj?.lojasAtendidas ?? null} anterior={mesmoTamanho ? ljAnt?.lojasAtendidas : null} suf="" casas={0} />} />
        <Tile i={2} Icone={HourglassMedium} cor="#e08a00" rotulo="Tempo médio na loja" valor={lj ? fmtDur(lj.tempoMedio) : '…'} sub={lj ? `Metade das entregas em até ${fmtDur(lj.tempoMediano)}` : 'Chegada até a saída do cliente'} delta={<Delta atual={lj?.tempoMedio ?? null} anterior={ljAnt?.tempoMedio} inverso suf=" min" casas={0} />} />
        <Tile i={3} Icone={SunHorizon} cor="#d05a8a" rotulo="Janela de entregas" valor={lj ? `${fmtHora(lj.primeiraEntrega)}–${fmtHora(lj.ultimaEntrega)}` : '…'} sub="1ª e última entrega · média por carga" />
        <Tile i={4} Icone={Truck} cor="#1f3864" rotulo="Cargas" valor={fmtInt(ag.cargas)} sub={`${ag.placas.length} placas`} />
        <Tile i={5} Icone={Path} cor="#1baf7a" rotulo="KM rodados" valor={fmtKm(ag.km)} sub={umDia ? `${fmtInt(ag.cargas)} cargas` : `${fmtKm(ag.km / Math.max(1, ag.diasCompletos))} por dia`} delta={<Delta atual={ag.km} anterior={mesmoTamanho ? agAnt?.km : null} suf=" km" casas={0} />} />
        <Tile i={6} Icone={Timer} cor="#7a5af0" rotulo="Operação média" valor={fmtDur(ag.operacaoMedia)} sub="Saída até a volta ao CD" delta={<Delta atual={ag.operacaoMedia} anterior={agAnt?.operacaoMedia} inverso suf=" min" casas={0} />} />
        <Tile i={7} Icone={Clock} cor="#2a78d6" rotulo="Tempo por entrega" valor={fmtDur(ag.porEntregaMedia)} sub="Operação dividida pelas entregas" delta={<Delta atual={ag.porEntregaMedia} anterior={agAnt?.porEntregaMedia} inverso suf=" min" casas={0} />} />
      </div>

      {!umDia && (
        <div className="grid gap-4 lg:grid-cols-5">
          <Painel titulo="Taxa de confirmação" sub={`Dia a dia · meta ${meta}%`} className="lg:col-span-3">
            {serieComp.length >= 1 ? (
              <LinhaTaxa
                pontos={serieComp.map(x => ({ chave: x.data, rotulo: dataCurta(x.data), valor: x.taxa }))}
                meta={meta}
                altura={260}
              />
            ) : <p className="py-16 text-center text-[13px] text-[var(--color-fg-muted)]">Insira mais dias para ver a evolução.</p>}
          </Painel>
          <Painel titulo="KM por dia" sub="Soma de todas as placas" className="lg:col-span-2">
            <Colunas
              pontos={serieComp.map(x => ({ chave: x.data, rotulo: dataCurta(x.data), valor: Math.round(x.km) }))}
              formatar={n => `${n.toLocaleString('pt-BR')} km`}
              altura={260}
            />
          </Painel>
        </div>
      )}

      {ordem && ordem.total.viagens > 0 && <SecaoOrdemRota o={ordem} umDia={umDia} podeAbrirRelatorio={podeInserir} />}
      {ordem && ordem.total.viagens === 0 && podeInserir && (
        <p className="dash-card px-5 py-4 text-[13px] text-[var(--color-fg-muted)]">
          <strong className="text-[var(--color-fg)]">Ordem da rota:</strong> ainda não subiram o relatório de ordem {umDia ? 'deste dia' : 'deste período'}. Suba em <a href="/painel/rioquality/ordem-rota" className="font-semibold text-[var(--color-accent)] underline">Rio Quality › Ordem da rota</a> ou troque o romaneio no Ao vivo pelo que tem a ordem.
        </p>
      )}

      {lj && lj.entregas > 0 && <HorariosETempo d={lj} />}

      {lj && !umDia && <TempoPorDia d={lj} />}

      <div className="grid gap-4 lg:grid-cols-2">
        {lj && <RankingLojas d={lj} umDia={umDia} />}
        <Painel titulo={umDia ? 'Piores placas do dia' : 'Piores placas do período'} sub="Menor taxa de confirmação — clique para abrir">
          <PioresPlacas placas={ag.placas} meta={meta} onPlaca={onPlaca} />
        </Painel>
      </div>

      <PorPlacaRotaMotorista ag={ag} umDia={umDia} meta={meta} onPlaca={onPlaca} ordem={ordem} />
    </div>
  )
}

// F3-10 (ACH-08): "Por placa | Por rota | Por motorista". Por rota abre com
// as piores rotas recorrentes (abaixo da meta em 3 dos últimos 5 dias).
function PorPlacaRotaMotorista({ ag, umDia, meta, onPlaca, ordem }: { ag: Agregado; umDia: boolean; meta: number; onPlaca: (p: PlacaAgg) => void; ordem: OrdemDashboard | null }) {
  const [visao, setVisao] = useState<Visao>('placa')
  const [aberto, setAberto] = useState<string | null>(null)
  const grupos = useMemo(() => (visao === 'placa' ? [] : agregarPor(ag.dias, visao)), [ag.dias, visao])
  const recorrentes = useMemo(() => (visao === 'rota' && !umDia ? pioresRecorrentes(grupos, meta) : []), [grupos, visao, umDia, meta])
  const trocar = (v: Visao) => { setVisao(v); setAberto(null) }
  const sub = visao === 'placa'
    ? 'Clique numa placa para ver o dia dela, NF por NF'
    : visao === 'rota'
      ? 'Todas as placas que rodaram cada rota — clique para ver o dia a dia'
      : 'Rotas e placas de cada motorista — clique para ver o dia a dia'
  return (
    <section className="dash-card animate-fade-up overflow-hidden">
      <div className="flex flex-col gap-3 px-5 pb-3 pt-5 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-[var(--color-fg)]">{visao === 'placa' ? 'Placas' : visao === 'rota' ? 'Rotas' : 'Motoristas'}</h3>
          <p className="mt-0.5 text-[12px] text-[var(--color-fg-muted)]">{sub}</p>
        </div>
        <SeletorVisao visao={visao} onTrocar={trocar} />
      </div>
      {visao === 'rota' && !umDia && (
        <div>
          <p className="px-5 pb-2 text-[12px] font-medium text-[var(--color-fg-muted)]">Piores rotas recorrentes · abaixo de {meta}% em 3 dos últimos 5 dias</p>
          <PioresRecorrentes lista={recorrentes} meta={meta} onAbrir={setAberto} />
        </div>
      )}
      {visao === 'placa'
        ? <TabelaPlacas placas={ag.placas} umDia={umDia} meta={meta} onPlaca={onPlaca} ordem={ordem} />
        : <TabelaGrupos key={visao} grupos={grupos} por={visao} umDia={umDia} meta={meta} aberto={aberto} onAbrir={setAberto} />}
    </section>
  )
}

function Hero({ ag, agAnt, umDia, meta }: { ag: Agregado; agAnt: Agregado | null; umDia: boolean; meta: number }) {
  const t = ag.taxa
  const pct = Math.max(0, Math.min(100, t ?? 0))
  const r = 52, c = 2 * Math.PI * r
  const serie = ag.serie.filter(s => !s.parcial && s.taxa != null)
  const min = Math.min(85, ...serie.map(s => s.taxa as number)), max = 100
  const pts = serie.map((s, i) => `${serie.length === 1 ? 50 : (i / (serie.length - 1)) * 100},${40 - (((s.taxa as number) - min) / (max - min || 1)) * 36}`).join(' ')
  return (
    <section className="dash-hero animate-fade-up overflow-hidden p-6 sm:p-8">
      <div className="flex flex-col gap-8 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-4 sm:gap-6">
          <svg viewBox="0 0 128 128" className="size-[84px] shrink-0 -rotate-90 sm:size-32">
            <circle cx="64" cy="64" r={r} fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth="12" />
            <circle cx="64" cy="64" r={r} fill="none" stroke={t != null && t >= meta ? '#5be08a' : t != null && t >= 85 ? '#ffc04d' : '#ff7a72'} strokeWidth="12" strokeLinecap="round"
              strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)} style={{ transition: 'stroke-dashoffset 1.1s cubic-bezier(0.32,0.72,0,1)' }} />
          </svg>
          <div>
            <p className="text-[13px] font-medium text-white/70">Taxa de confirmação {umDia ? 'do dia' : 'no período'}</p>
            <p className="mt-1 text-[44px] font-semibold leading-none tracking-[-0.04em] tabular-nums sm:text-[64px]">{fmtPct(t)}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-white/75">
              <span>{fmtInt(ag.entregues)} de {fmtInt(ag.nfsNaConta)} NFs</span>
              {agAnt?.taxa != null && t != null && (
                <span className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[12px] font-semibold ${t - agAnt.taxa >= 0 ? 'bg-[#5be08a]/20 text-[#8af0ad]' : 'bg-[#ff7a72]/20 text-[#ffaaa4]'}`}>
                  {t - agAnt.taxa >= 0 ? <ArrowUp size={11} weight="bold" /> : <ArrowDown size={11} weight="bold" />}
                  {Math.abs(t - agAnt.taxa).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} pts vs anterior
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-6 lg:min-w-[440px]">
          <HeroMini rotulo="Dias analisados" valor={fmtInt(ag.diasCompletos)} />
          <HeroMini rotulo={`Na meta (≥${meta}%)`} valor={`${serie.filter(s => (s.taxa as number) >= meta).length}/${serie.length}`} />
          <HeroMini rotulo="Placas" valor={fmtInt(ag.placas.length)} />
          {serie.length >= 2 && (
            <svg viewBox="0 0 100 42" preserveAspectRatio="none" className="col-span-3 h-12 w-full">
              <polyline points={pts} fill="none" stroke="rgba(255,255,255,0.85)" strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
            </svg>
          )}
        </div>
      </div>
    </section>
  )
}

function HeroMini({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <div>
      <p className="text-[12px] text-white/60">{rotulo}</p>
      <p className="mt-0.5 text-[24px] font-semibold tracking-[-0.02em] tabular-nums">{valor}</p>
    </div>
  )
}

function Tile({ i, Icone, cor, rotulo, valor, sub, delta }: { i: number; Icone: PhosphorIcon; cor: string; rotulo: string; valor: string; sub?: string; delta?: React.ReactNode }) {
  return (
    <div className="dash-card dash-card-hover animate-fade-up p-4 sm:p-5" style={{ animationDelay: `${60 + i * 40}ms` }}>
      <div className="flex items-start justify-between gap-2">
        <span className="dash-icone" data-cor={cor}><Icone size={19} /></span>
        {delta}
      </div>
      <p className="mt-4 text-[13px] font-medium text-[var(--color-fg-muted)]">{rotulo}</p>
      <p className="mt-0.5 whitespace-nowrap text-[22px] font-semibold leading-tight tracking-[-0.025em] text-[var(--color-fg)] tabular-nums sm:text-[28px]">{valor}</p>
      {sub && <p className="mt-0.5 text-[12px] text-[var(--color-fg-subtle)]">{sub}</p>}
    </div>
  )
}

function Painel({ titulo, sub, children, className = '', semPadding }: { titulo: string; sub?: string; children: React.ReactNode; className?: string; semPadding?: boolean }) {
  return (
    <section className={`dash-card animate-fade-up ${semPadding ? 'overflow-hidden' : 'p-5'} ${className}`}>
      <div className={semPadding ? 'px-5 pb-3 pt-5' : 'mb-4'}>
        <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-[var(--color-fg)]">{titulo}</h3>
        {sub && <p className="mt-0.5 text-[12px] text-[var(--color-fg-muted)]">{sub}</p>}
      </div>
      {children}
    </section>
  )
}

function PioresPlacas({ placas, meta, onPlaca }: { placas: PlacaAgg[]; meta: number; onPlaca: (p: PlacaAgg) => void }) {
  const lista = placas.filter(p => p.taxa != null && p.nfPlanejado > 0).sort((a, b) => (a.taxa ?? 0) - (b.taxa ?? 0)).slice(0, 8)
  if (!lista.length) return <p className="py-10 text-center text-[13px] text-[var(--color-fg-muted)]">Sem placas.</p>
  return (
    <ul className="flex flex-col gap-2.5">
      {lista.map(p => {
        const t = tom(p.taxa, meta)
        return (
          <li key={p.placa}>
            <button type="button" onClick={() => onPlaca(p)} className="group w-full text-left">
              <div className="mb-1 flex items-baseline justify-between gap-3 text-[13px]">
                <span className="min-w-0 truncate"><b className="font-semibold text-[var(--color-fg)]">{p.placa}</b> <span className="text-[var(--color-fg-muted)]">· {p.motorista || p.destino || '—'}</span></span>
                <span className="shrink-0 font-semibold tabular-nums" style={{ color: COR_TOM[t] }}>{fmtPct(p.taxa)} <span className="font-normal text-[var(--color-fg-subtle)]">{p.nfConfirmadas}/{p.nfPlanejado - p.nfForaDaConta}</span></span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-[var(--color-bg-subtle)]">
                <div className="h-full rounded-full transition-[filter] group-hover:brightness-110" style={{ width: `${Math.min(100, p.taxa ?? 0)}%`, background: COR_TOM[t] }} />
              </div>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

type Col = 'placa' | 'taxa' | 'nfs' | 'km' | 'operacao' | 'porEntrega' | 'dias' | 'ordem'

function TabelaPlacas({ placas, umDia, meta, onPlaca, ordem: ordemRota }: { placas: PlacaAgg[]; umDia: boolean; meta: number; onPlaca: (p: PlacaAgg) => void; ordem: OrdemDashboard | null }) {
  // 16/11: % na ordem da rota por placa (Rio Quality com ordem no período).
  const ordemPorPlaca = useMemo(() => {
    if (!ordemRota || ordemRota.total.viagens === 0) return null
    return new Map(ordemRota.placas.map(a => [normPlaca(a.nome), a]))
  }, [ordemRota])
  const [busca, setBusca] = useState('')
  const [ordem, setOrdem] = useState<{ col: Col; desc: boolean }>({ col: 'taxa', desc: false })
  // 23/11 (gestor: "esses aí não tiveram nota dia 20, fica feio"): placa da
  // escala sem nenhuma nota na conta (carro trocado ou que não saiu) sai da
  // tabela e vira uma linha discreta embaixo.
  const comNota = useMemo(() => placas.filter(p => p.nfPlanejado - p.nfForaDaConta > 0), [placas])
  const semNota = useMemo(() => placas.filter(p => p.nfPlanejado - p.nfForaDaConta <= 0).map(p => p.placa).sort(), [placas])
  const linhas = useMemo(() => {
    const b = busca.trim().toUpperCase()
    const f = comNota.filter(p => !b || p.placa.includes(b) || p.motorista.toUpperCase().includes(b) || p.destino.toUpperCase().includes(b))
    const v = (p: PlacaAgg): number | string => {
      switch (ordem.col) {
        case 'placa': return p.placa
        case 'taxa': return p.taxa ?? -1
        case 'nfs': return p.nfPlanejado
        case 'km': return (umDia ? p.km : kmPorDia(p)) ?? -1
        case 'operacao': return p.operacaoMedia ?? -1
        case 'porEntrega': return p.porEntregaMedia ?? -1
        case 'dias': return p.dias
        case 'ordem': return ordemPorPlaca?.get(normPlaca(p.placa))?.pct ?? 999
      }
    }
    return f.sort((a, b2) => {
      const x = v(a), y = v(b2)
      const r = typeof x === 'string' ? x.localeCompare(y as string) : (x as number) - (y as number)
      return ordem.desc ? -r : r
    })
  }, [comNota, busca, ordem, ordemPorPlaca, umDia])

  const th = (col: Col, rotulo: string, dir = false) => (
    <th className={`whitespace-nowrap px-4 py-2.5 font-medium ${dir ? 'text-right' : 'text-left'}`}>
      <button type="button" onClick={() => setOrdem(o => ({ col, desc: o.col === col ? !o.desc : col !== 'placa' && col !== 'taxa' && col !== 'ordem' }))}
        className={`inline-flex items-center gap-1 transition-colors hover:text-[var(--color-fg)] ${ordem.col === col ? 'text-[var(--color-fg)]' : ''}`}>
        {rotulo}<CaretUpDown size={11} className={ordem.col === col ? 'opacity-100' : 'opacity-40'} />
      </button>
    </th>
  )

  return (
    <div>
      <div className="px-5 pb-3">
        <label className="flex h-9 items-center gap-2 rounded-full border border-[var(--color-border)] bg-[var(--color-bg)] px-3.5 text-[13px] focus-within:border-[var(--color-accent)]">
          <MagnifyingGlass size={14} className="text-[var(--color-fg-subtle)]" />
          <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Buscar placa, motorista ou destino" className="w-full bg-transparent outline-none placeholder:text-[var(--color-fg-subtle)]" />
        </label>
      </div>
      <div className="max-h-[520px] overflow-auto">
        <table className="w-full min-w-[720px] text-[13px]">
          <thead className="sticky top-0 z-[1] bg-[var(--color-bg-elevated)] text-[12px] text-[var(--color-fg-muted)]">
            <tr className="border-y border-[var(--color-border)]">
              {th('placa', 'Placa')}
              {th('taxa', 'Taxa')}
              {ordemPorPlaca && th('ordem', 'Na ordem da rota')}
              {th('nfs', 'NFs', true)}
              {!umDia && th('dias', 'Dias', true)}
              {th('km', umDia ? 'KM' : 'KM/dia', true)}
              {th('operacao', 'Operação', true)}
              {th('porEntrega', 'Por entrega', true)}
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {linhas.map(p => {
              const t = tom(p.taxa, meta)
              return (
                <tr key={p.placa} onClick={() => onPlaca(p)} className="group cursor-pointer border-b border-[var(--color-border)] transition-colors hover:bg-[var(--color-bg-subtle)]">
                  <td className="px-4 py-3">
                    <div className="font-semibold text-[var(--color-fg)]">{p.placa}</div>
                    <div className="max-w-[220px] truncate text-[12px] text-[var(--color-fg-muted)]">{p.motorista || '—'} · {p.destino || '—'}</div>
                  </td>
                  <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <span className="w-14 text-right font-semibold tabular-nums" style={{ color: COR_TOM[t] }}>{fmtPct(p.taxa)}</span>
                        <span className="h-1.5 w-20 overflow-hidden rounded-full bg-[var(--color-bg-subtle)]">
                          <span className="block h-full rounded-full" style={{ width: `${Math.min(100, p.taxa ?? 0)}%`, background: COR_TOM[t] }} />
                        </span>
                      </div>
                  </td>
                  {ordemPorPlaca && (() => {
                    const o = ordemPorPlaca.get(normPlaca(p.placa))
                    return (
                      <td className="whitespace-nowrap px-4 py-3" title={o ? `${o.naOrdem} de ${o.entregas} entregas na sequência planejada${o.invertidas ? ` · ${o.invertidas} de trás pra frente` : ''}` : 'Sem ordem da rota para esta placa'}>
                        {o ? (
                          <span className="flex items-center gap-2">
                            <span className="w-12 text-right font-semibold tabular-nums" style={{ color: o.pct < META_ORDEM ? 'var(--color-warning)' : 'var(--color-fg)' }}>{fmtPct(o.pct)}</span>
                            <span className="text-[11.5px] tabular-nums text-[var(--color-fg-subtle)]">{o.naOrdem}/{o.entregas}</span>
                          </span>
                        ) : <span className="text-[var(--color-fg-subtle)]">—</span>}
                      </td>
                    )
                  })()}
                  <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">
                    {fmtInt(p.nfConfirmadas)}<span className="text-[var(--color-fg-subtle)]">/{fmtInt(p.nfPlanejado - p.nfForaDaConta)}</span>
                  </td>
                  {!umDia && <td className="px-4 py-3 text-right tabular-nums">{p.dias}</td>}
                  <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums" title={umDia ? undefined : `${fmtKm(p.km)} no período`}>{fmtKm(umDia ? p.km : kmPorDia(p))}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{fmtDur(p.operacaoMedia)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{fmtDur(p.porEntregaMedia)}</td>
                  <td className="pr-4 text-[var(--color-fg-subtle)]"><CaretRight size={14} className="transition-transform group-hover:translate-x-0.5" /></td>
                </tr>
              )
            })}
            {linhas.length === 0 && (
              <tr><td colSpan={ordemPorPlaca ? 9 : 8} className="px-4 py-10 text-center text-[13px] text-[var(--color-fg-muted)]">Nenhuma placa encontrada.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {semNota.length > 0 && (
        <p className="px-5 pt-3 text-[12px] text-[var(--color-fg-subtle)]">
          {semNota.length === 1 ? '1 placa da escala ficou' : `${semNota.length} placas da escala ficaram`} sem nota na conta (carro trocado ou que não saiu): {semNota.join(', ')}
        </p>
      )}
    </div>
  )
}
