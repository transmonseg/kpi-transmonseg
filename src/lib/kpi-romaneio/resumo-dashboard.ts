import ExcelJS from 'exceljs'
import { nfsForaDaConta } from './ao-vivo'

// Dashboard (redesign 04/10/2026): resumo de cada geração extraído da PRÓPRIA
// planilha entregue -- os números do dashboard batem com o que a operação
// recebeu, sem segunda regra de cálculo. Gravado em
// kpi_romaneio_geracoes.resumo (jsonb).

export type CargaResumo = {
  carga: string
  placa: string
  destino: string
  motorista: string
  nfPlanejado: number | null
  nfConfirmadas: number | null
  km: number | null
  saida: string | null
  chegada: string | null
  tempoOperacaoMin: number | null
  tempoMedioMin: number | null
  /** NFs da carga que ficaram FORA da taxa (sem rastreador, carga inteira com
   *  placa da escala divergente, carga sem placa) -- a taxa por placa ignora. */
  nfForaDaConta?: number
  /** NFs da carga de placa sem rastreador: CONTAM como corretas na taxa
   *  (já somadas em nfConfirmadas) e seguem marcadas "sem rastreador". */
  nfSemRastreador?: number
}

export type NfResumo = {
  placa: string
  carga: string
  nf: string
  cliente: string
  endereco: string
  chegada: string | null
  saida: string | null
  tempoMin: number | null
  status: string
  categoria: string | null // null = ENTREGUE
}

export type ResumoGeracao = {
  versao: 1
  taxa: number | null
  nfsNaConta: number | null
  entregues: number | null
  pendentes: number
  semRastreador: number
  /** NFs "AGUARDANDO - ROTA EM ANDAMENTO": geração no meio do dia (parcial). */
  aguardando?: number
  foraDaConta: number | null
  cargas: CargaResumo[]
  motivos: Record<string, number>
  /** F3-01 (ACH-01): dia do Dashboard gravado a partir do fechamento das
   *  00:30 (automatico ou pelo botao "trocar"). Ausente = planilha inserida. */
  origem?: 'fechamento'
  /** F3-01: calculado_em do fechamento que gerou este resumo. */
  fechamentoEm?: string
  /** F3-04 (ACH-10): motivo dado ao gerar de novo um dia ja' fechado. */
  motivoRegeracao?: string
  /** F3-04 (D-26): versao escondida do historico, sem apagar (ex.: 17/10 com o romaneio de 16/10). */
  oculta?: { motivo: string; por: string; em: string }
}

const ABAS_FIXAS = new Set(['Auditoria', 'Avisos'])

function texto(v: ExcelJS.CellValue): string {
  if (v == null) return ''
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map(t => t.text).join('')
    if ('result' in v) return String(v.result ?? '')
    if ('text' in v) return String(v.text)
  }
  return String(v)
}

function numero(v: ExcelJS.CellValue): number | null {
  // Célula numérica (KM 310.2, NF 31) vem como number -- nunca reinterpretar
  // o ponto decimal como milhar.
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = texto(v).trim()
  if (!s) return null
  const n = Number(s.replace(/\./g, '').replace(',', '.'))
  return Number.isFinite(n) ? n : null
}

function inteiroBr(s: string): number {
  return Number(s.replace(/\./g, ''))
}

/** "10h38min" -> 638; "0h22min" -> 22; vazio -> null. */
export function minutosDeDuracao(s: string): number | null {
  const m = /^\s*(\d+)h(\d+)min\s*$/.exec(s)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

/** D-04: categoria da placa provisória/fictícia (fora da conta). */
export const CATEGORIA_PLACA_PROVISORIA = 'Placa provisória ou fictícia'

/** Categoria curta do STATUS de uma NF não entregue (rótulo do relatório). */
export function categoriaPendencia(status: string): string {
  const s = status.toUpperCase()
  if (s.startsWith('SEM RASTREADOR')) return 'Sem rastreador'
  if (s.startsWith('AGUARDANDO')) return 'Aguardando fim da rota'
  if (s.startsWith('VEÍCULO NÃO SAIU DA BASE') || s.startsWith('VEÍCULO SEM MOVIMENTO')) return 'Não saiu da base'
  if (s.startsWith('PARADA COMPARTILHADA')) return 'Parada compartilhada (revisar)'
  if (s.startsWith('PARADA CURTA DE OUTRO ENDEREÇO')) return 'Parada de outro endereço'
  if (s.startsWith('PARADA DE OUTRO CLIENTE')) return 'Parada de outro endereço'
  if (s.startsWith('PARADA CURTA PARA VÁRIOS')) return 'Parada de outro endereço'
  if (s.startsWith('CADASTRO DO CLIENTE NA UNITRAC DIVERGE') || s.startsWith('ENDEREÇO DO ROMANEIO A CONFERIR')) return 'Cadastro divergente'
  if (s.startsWith('ENDEREÇO COM COORDENADA IMPRECISA') || s.startsWith('COORDENADA APROXIMADA')) return 'Coordenada imprecisa'
  if (s.startsWith('ENDEREÇO NÃO LOCALIZADO')) return 'Endereço não localizado'
  if (s.startsWith('NÃO FOI AO CLIENTE')) return 'Não foi ao cliente'
  // F2-07 (KN-05): NAO FOI dentro de buraco de sinal (pendente, na conta).
  if (s.startsWith('SEM SINAL NO TRECHO DO CLIENTE')) return 'Sem sinal no trecho'
  // F2-09 (KN-06, D-05): rastreador com falha no dia (pendente, na conta).
  if (s.startsWith('RASTREADOR COM FALHA NO DIA')) return 'Rastreador com falha'
  if (s.startsWith('PARADA PRÓXIMA')) return 'Parada próxima'
  if (s.startsWith('PASSOU NO ENDEREÇO') || s.startsWith('PAROU NO ENDEREÇO')) return 'Passou sem registrar'
  if (s.startsWith('PASSOU A 500m-2km')) return 'Passou perto sem parar'
  if (s.startsWith('CLIENTE SEM ACESSO RODOVIÁRIO')) return 'Ilha (sem estrada)'
  if (s.startsWith('CARGA SEM PLACA')) return 'Carga sem placa'
  // D-04 (plano mestre 23/10): placa provisoria/ficticia, fora da conta.
  if (s.startsWith('PLACA PROVISÓRIA') || s.startsWith('PLACA FICTÍCIA')) return CATEGORIA_PLACA_PROVISORIA
  if (s.startsWith('PLACA DA ESCALA NÃO PASSOU')) return 'Placa da escala divergente'
  if (s.startsWith('SEM CONFIRMAÇÃO') || s === '') return 'Sem confirmação'
  return 'Outros'
}

export async function extrairResumoKpiXlsx(buf: Buffer | ArrayBuffer): Promise<ResumoGeracao> {
  return (await extrairKpiCompleto(buf)).resumo
}

/** Data do KPI: nome da aba principal ("KPI 2026-10-02") ou o título
 *  ("..., 02 de Outubro de 2026"). null quando não dá pra saber. */
function dataDoKpi(wb: ExcelJS.Workbook): string | null {
  const nome = wb.worksheets[0]?.name ?? ''
  const m = /(\d{4}-\d{2}-\d{2})/.exec(nome)
  if (m) return m[1]
  const titulo = texto(wb.worksheets[0]?.getCell(1, 1).value ?? null)
  const meses = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
  const t = /(\d{1,2}) de ([a-zç]+) de (\d{4})/i.exec(titulo)
  if (t) {
    const mi = meses.indexOf(t[2].toLowerCase())
    if (mi >= 0) return `${t[3]}-${String(mi + 1).padStart(2, '0')}-${t[1].padStart(2, '0')}`
  }
  return null
}

const hhmm = (s: string) => (/^\d{1,2}:\d{2}$/.test(s.trim()) ? s.trim() : null)

function horaCd(t: string): string | null {
  const m = /^(\d{1,2}:\d{2})(?: \(Unitrac\))?$/.exec(t.trim())
  return m ? m[1] : null
}

const NF_DA_PLANILHA = /^\d+(-\d+)?$|^SEMNF-\d+-\d+$|^[A-Z]{3}\d[A-Z0-9]\d{2}-\d+$/

export async function extrairKpiCompleto(buf: Buffer | ArrayBuffer): Promise<{ data: string | null; resumo: ResumoGeracao; nfs: NfResumo[] }> {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buf as ArrayBuffer)
  const principal = wb.worksheets[0]
  const nfs: NfResumo[] = []

  const cargas: CargaResumo[] = []
  let linhaTaxa = ''
  principal.eachRow((row, n) => {
    const v = row.values as ExcelJS.CellValue[] // 1-based
    const c1 = texto(v[1])
    // F3-08: dia corrente com NF aguardando sai "TAXA PARCIAL (n aguardando)".
    if (c1.startsWith('TAXA DE CONFIRMAÇÃO') || c1.startsWith('TAXA PARCIAL (')) { linhaTaxa = c1; return }
    if (n < 3 || !c1 || c1 === 'CARGA') return
    const placa = texto(v[2])
    if (!placa) return
    cargas.push({
      carga: c1,
      placa,
      destino: texto(v[3]),
      motorista: texto(v[4]),
      nfPlanejado: numero(v[9]),
      nfConfirmadas: numero(v[10]),
      km: numero(v[12]),
      // Só horário (a planilha põe "SEM RASTREADOR" nessas colunas às vezes).
      // F2-06: "08:53 (Unitrac)" vale a hora; "ESTIMADA (SEM SINAL ATÉ ..)" nao.
      saida: horaCd(texto(v[13])),
      chegada: horaCd(texto(v[14])),
      tempoOperacaoMin: minutosDeDuracao(texto(v[15])),
      tempoMedioMin: minutosDeDuracao(texto(v[16])),
    })
  })

  // KPI-09: "sem NF na conta" no lugar do % quando o denominador e' 0 -> taxa null.
  const mTaxa = /TAXA (?:DE CONFIRMAÇÃO|PARCIAL \([\d.]+ aguardando\)):\s*(?:([\d,]+)%|sem NF na conta)\s*\(([\d.]+) de ([\d.]+) NFs/.exec(linhaTaxa)
  const mFora = /([\d.]+) fora da conta[);]/.exec(linhaTaxa.split('|')[1] ?? linhaTaxa)
  const taxa = mTaxa?.[1] ? Number(mTaxa[1].replace(',', '.')) : null
  const entregues = mTaxa ? inteiroBr(mTaxa[2]) : null
  const nfsNaConta = mTaxa ? inteiroBr(mTaxa[3]) : null

  const motivos: Record<string, number> = {}
  let pendentes = 0
  let semRastreador = 0
  let aguardando = 0
  for (const ws of wb.worksheets.slice(1)) {
    if (ABAS_FIXAS.has(ws.name)) continue
    ws.eachRow((row, n) => {
      if (n < 4) return
      const v = row.values as ExcelJS.CellValue[]
      const nf = texto(v[2])
      // KPI-01: NF repetida com outra entrega vira NF-2, e a RQ antiga usa
      // NF sintetica PLACA-n -- as duas estao na conta e nao podem sumir da tela.
      if (!NF_DA_PLANILHA.test(nf)) return
      const status = texto(v[8]).trim()
      const entregue = status.startsWith('ENTREGUE')
      nfs.push({
        placa: ws.name,
        carga: texto(v[1]),
        nf,
        cliente: texto(v[3]),
        endereco: texto(v[4]),
        chegada: hhmm(texto(v[5])),
        saida: hhmm(texto(v[6])),
        tempoMin: minutosDeDuracao(texto(v[7])),
        status,
        categoria: entregue ? null : categoriaPendencia(status),
      })
      if (entregue) return
      const cat = categoriaPendencia(status)
      if (cat === 'Sem rastreador') semRastreador++
      else if (cat === 'Aguardando fim da rota') aguardando++
      else pendentes++
      motivos[cat] = (motivos[cat] ?? 0) + 1
    })
  }

  // Fora da conta por carga+placa: mesma regra da linha de taxa da planilha
  // (sem rastreador e carga sem placa sempre; placa da escala divergente só
  // quando a carga INTEIRA tem o rótulo).
  const confirmadasJaSomamSemRastreador = linhaTaxa.includes(' · CONTA: ')
  const porCarga = new Map<string, NfResumo[]>()
  for (const n of nfs) porCarga.set(`${n.carga}::${n.placa}`, [...(porCarga.get(`${n.carga}::${n.placa}`) ?? []), n])
  for (const c of cargas) {
    const lista = porCarga.get(`${c.carga}::${c.placa}`) ?? []
    const inteiraDivergente = lista.length > 0 && lista.every(n => n.categoria === 'Placa da escala divergente')
    // Sem rastreador conta como CORRETA (04/10): soma em nfConfirmadas e fica
    // dentro da conta; nfSemRastreador guarda quantas foram. F1-09 (23/10): a
    // planilha com " · CONTA:" na linha de taxa ja' traz NF CONFIRMADAS com o
    // sem rastreador somado -- so' as antigas precisam da soma aqui.
    const semRast = lista.filter(n => n.categoria === 'Sem rastreador').length
    c.nfSemRastreador = semRast
    if (!confirmadasJaSomamSemRastreador) c.nfConfirmadas = (c.nfConfirmadas ?? 0) + semRast
    // KPI-02 (auditoria 03/11): a mesma regra de fora da conta da taxa do dia
    // (nfsForaDaConta = entraNaTaxa: não saiu da base, consulta falhou/suspeita,
    // provisória/fictícia, sem placa, escala inteira) + aguardando, que também
    // sai do denominador. Antes "não saiu da base" contava como falha da placa.
    const fora = nfsForaDaConta(lista)
    c.nfForaDaConta = lista.filter(n => fora.has(`${n.carga}::${n.nf}`) || n.categoria === 'Aguardando fim da rota' || n.categoria === 'Carga sem placa' || n.categoria === CATEGORIA_PLACA_PROVISORIA || (inteiraDivergente && n.categoria === 'Placa da escala divergente')).length
    // Carga inteira trocada está FORA da taxa: não é pendência (04/10).
    if (inteiraDivergente) {
      const resto = (motivos['Placa da escala divergente'] ?? 0) - lista.length
      if (resto > 0) motivos['Placa da escala divergente'] = resto
      else delete motivos['Placa da escala divergente']
    }
  }
  if (motivos['Carga sem placa']) delete motivos['Carga sem placa']
  delete motivos[CATEGORIA_PLACA_PROVISORIA]
  // Sem rastreador não é pendência (conta como correta): sai do gráfico de motivos.
  delete motivos['Sem rastreador']

  const resumo: ResumoGeracao = {
    versao: 1,
    taxa,
    nfsNaConta,
    entregues,
    // Pendentes NA CONTA (denominador - entregues) quando a linha de taxa
    // existe; senão, a contagem das abas (inclui carga sem placa).
    pendentes: nfsNaConta != null && entregues != null ? nfsNaConta - entregues : pendentes,
    semRastreador,
    aguardando,
    foraDaConta: mFora ? inteiroBr(mFora[1]) : null,
    cargas,
    motivos,
  }
  return { data: dataDoKpi(wb), resumo, nfs }
}
