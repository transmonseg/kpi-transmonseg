import { copiaIsolada } from '@/lib/pdf-copia-isolada'
import type { LinhaRomaneio } from './types'
import { ENDERECO_NAO_IDENTIFICADO } from './correcao-por-alvo'
import { nfSemNumero } from './nf-sem-numero'

const HEADER_RE = /^PLACA\/MOTORISTA:(.+?)\s*\/\s*(.+?)CARGA\/DESTINO:(\d+)\s*\/\s*(.+)$/
const AJUDANTE_RE = /^AJUDANTE\(S\):(.*)$/
// NF pode vir vazia: em 03/11/2026 a Nutry mandou a carga 101465 inteira como
// " / 2081 - ESTRELA DOS PAGOS". A linha NAO pode sumir (a carga ficava fora do
// KPI); a NF vira um id sintetico estavel, unico por carga+cliente.
const NF_CLIENTE_RE = /^(\d*)\s*\/\s*(\d+)\s*-\s*(.+)$/

const FIM_CLIENTE_RE = /^NF\s*\/\s*CLIENTE:\s*$/
const TOTAL_RE = /^Total de \d+ clientes?$/i

type Contexto = { carga: string; destino: string; placa: string; motorista: string; ajudantes: string[] }

/** Pura -- recebe o texto ja extraido (pdf-parse) e devolve as linhas.
 *  Separada do I/O de PDF pra ser testavel sem PDF real. */
export function parseRomaneioTexto(texto: string): LinhaRomaneio[] {
  const linhas: LinhaRomaneio[] = []
  let ctx: Contexto | null = null
  let pendente: { nf: string; codigo: string; nome: string } | null = null

  for (const raw of texto.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue

    const h = line.match(HEADER_RE)
    if (h) {
      ctx = { placa: h[1].trim(), motorista: h[2].trim(), carga: h[3], destino: h[4].trim(), ajudantes: [] }
      pendente = null
      continue
    }
    if (!ctx) continue

    const aj = line.match(AJUDANTE_RE)
    if (aj) {
      ctx.ajudantes = aj[1].split(',').map(s => s.trim()).filter(Boolean)
      continue
    }
    if (TOTAL_RE.test(line) || FIM_CLIENTE_RE.test(line)) {
      pendente = null
      continue
    }

    const nfM = line.match(NF_CLIENTE_RE)
    if (nfM) {
      // Duas linhas de NF/CLIENTE consecutivas sem endereco entre elas nao
      // tem evidencia no PDF real (formato sempre intercala endereco), mas
      // e' barato blindar: em vez de descartar silenciosamente o pendente
      // anterior, emite a linha dele sem endereco antes de trocar de NF.
      if (pendente) {
        linhas.push({
          carga: ctx.carga,
          destino: ctx.destino,
          placa: ctx.placa,
          motorista: ctx.motorista,
          ajudantes: ctx.ajudantes,
          nf: pendente.nf,
          clienteCodigo: pendente.codigo,
          clienteNome: pendente.nome,
          endereco: ENDERECO_NAO_IDENTIFICADO,
        })
      }
      pendente = { nf: nfM[1] || nfSemNumero(ctx.carga, nfM[2]), codigo: nfM[2], nome: nfM[3].trim() }
      continue
    }
    if (pendente) {
      linhas.push({
        carga: ctx.carga,
        destino: ctx.destino,
        placa: ctx.placa,
        motorista: ctx.motorista,
        ajudantes: ctx.ajudantes,
        nf: pendente.nf,
        clienteCodigo: pendente.codigo,
        clienteNome: pendente.nome,
        endereco: line,
      })
      pendente = null
    }
  }
  return linhas
}

/** Data de impressao do cabecalho do PDF ("15/10/2026 07:53", repetida em toda
 *  pagina) como YYYY-MM-DD; null se nao achar. Mesma regra do monitoramento
 *  (extrairDataRomaneio) pra os dois sistemas concordarem sobre o dia. */
export function extrairDataCabecalhoRomaneio(texto: string): string | null {
  const m = texto.match(/(\d{2})\/(\d{2})\/(\d{4})\s+\d{2}:\d{2}/)
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null
}

export async function parseRomaneioComData(buffer: Buffer): Promise<{ linhas: LinhaRomaneio[]; data: string | null }> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pdfParse = require('pdf-parse') as (buf: Buffer) => Promise<{ text: string }>
  const { text } = await pdfParse(copiaIsolada(buffer))
  return { linhas: parseRomaneioTexto(text), data: extrairDataCabecalhoRomaneio(text) }
}

export async function parseRomaneio(buffer: Buffer): Promise<LinhaRomaneio[]> {
  return (await parseRomaneioComData(buffer)).linhas
}
