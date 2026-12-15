import { getDocument } from 'pdfjs-serverless'
import type { LinhaEscala } from './types'
import { dataImpressaDoTexto } from './validar-escala'

export type ItemTexto = { str: string; x: number }
type ItemComLinha = ItemTexto & { y: number; page: number }
type LinhaVisual = { y: number; page: number; items: ItemTexto[] }

const CARGA_RE = /^\d{4,6}$/
const PLACA_RE = /([A-Z]{3}[\s-]?\d[A-Z0-9]\d{2}|[A-Z]{3}[\s-]?\d{4})$/
const VEICULO_COM_DESTINO_RE = /^\d+\s*-\s*([A-Z]{3}[\s-]?\d[A-Z0-9]\d{2}|[A-Z]{3}[\s-]?\d{4})\s+(\D.*)$/
const NF_MOTORISTA_RE = /^(\d+)\s+(.+)$/

function itensEmFaixa(items: ItemTexto[], min: number, max: number): ItemTexto[] {
  return items.filter(it => it.x >= min && it.x < max).sort((a, b) => a.x - b.x)
}

function textoEmFaixa(items: ItemTexto[], min: number, max: number): string {
  return itensEmFaixa(items, min, max).map(it => it.str.trim()).filter(Boolean).join(' ').trim()
}

function normalizaPlaca(p: string): string {
  return p.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/** Pura -- recebe os itens de UMA linha visual (ja agrupados por Y) e
 *  devolve a linha da escala, ou null se nao for linha de dado. */
export function linhaParaEscala(items: ItemTexto[]): LinhaEscala | null {
  const cargaItem = itensEmFaixa(items, 8, 28)[0]
  if (!cargaItem || !CARGA_RE.test(cargaItem.str.trim())) return null

  const veiculoRaw = textoEmFaixa(items, 35, 60)
  // 14/12 (carga 104838): o PDF juntou veiculo e destino num texto so'
  // ("101 - TTH6H80 ILHA DO GOVERNADOR") e a linha sumia da escala.
  const grudado = veiculoRaw.match(VEICULO_COM_DESTINO_RE)
  const placaM = grudado ? null : veiculoRaw.match(PLACA_RE)
  if (!placaM && !grudado) return null
  const placaRaw = (grudado ? grudado[1] : placaM![1]).trim()

  const destino = [grudado?.[2].trim(), textoEmFaixa(items, 85, 145)].filter(Boolean).join(' ')
  const pesoRaw = itensEmFaixa(items, 188, 216)[0]?.str.trim() ?? null
  const entRaw = itensEmFaixa(items, 216, 231)[0]?.str.trim() ?? null
  const nfMotoristaRaw = textoEmFaixa(items, 231, 398)
  const ajudante1 = textoEmFaixa(items, 398, 558) || null
  const ajudante2 = textoEmFaixa(items, 558, 715) || null
  // F3-06 (ING-12): coluna DUPLICADO ("MOT,", "VEICULO", "AJUD1,"). Era lida
  // como "status do rastreador" (Task 3, plano 2026-10-03); ver types.ts.
  const duplicadoRaw = textoEmFaixa(items, 715, 820) || null

  const nfM = nfMotoristaRaw.match(NF_MOTORISTA_RE)
  const nfPlanejado = nfM ? parseInt(nfM[1], 10) : null
  const motorista = nfM ? nfM[2].trim() : nfMotoristaRaw

  return {
    carga: cargaItem.str.trim(),
    placaRaw,
    placaNorm: normalizaPlaca(placaRaw),
    destino,
    motorista,
    ajudante1,
    ajudante2,
    pesoKg: pesoRaw ? parseInt(pesoRaw.replace(/\./g, ''), 10) : null,
    entPlanejado: entRaw ? parseInt(entRaw, 10) : null,
    nfPlanejado,
    duplicado: duplicadoRaw,
  }
}

function agruparPorLinha(items: ItemComLinha[], tol = 3): LinhaVisual[] {
  const sorted = [...items].sort((a, b) => {
    if (a.page !== b.page) return a.page - b.page
    if (Math.abs(a.y - b.y) > tol) return b.y - a.y
    return a.x - b.x
  })
  const linhas: LinhaVisual[] = []
  for (const it of sorted) {
    const last = linhas[linhas.length - 1]
    if (last && it.page === last.page && Math.abs(last.y - it.y) <= tol) {
      last.items.push(it)
    } else {
      linhas.push({ y: it.y, page: it.page, items: [it] })
    }
  }
  return linhas
}

export async function parseEscala(buffer: Buffer): Promise<LinhaEscala[]> {
  const pdf = await getDocument({ data: new Uint8Array(buffer), useSystemFonts: true }).promise
  const items: ItemComLinha[] = []
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p)
    const content = await page.getTextContent()
    for (const item of content.items) {
      if (!('str' in item)) continue
      const it = item as { str: string; transform: number[] }
      if (!it.str.trim()) continue
      items.push({ str: it.str, x: it.transform[4], y: it.transform[5], page: p })
    }
  }
  const linhas = agruparPorLinha(items)
  return linhas.map(l => linhaParaEscala(l.items)).filter((l): l is LinhaEscala => l !== null)
}

/** F1-13: data impressa no topo da 1a pagina (so' pra mensagem de escala recusada). */
export async function dataImpressaEscala(buffer: Buffer): Promise<string | null> {
  try {
    const pdf = await getDocument({ data: new Uint8Array(buffer), useSystemFonts: true }).promise
    const content = await (await pdf.getPage(1)).getTextContent()
    return dataImpressaDoTexto(content.items.filter(i => 'str' in i).map(i => (i as { str: string }).str))
  } catch {
    return null
  }
}
