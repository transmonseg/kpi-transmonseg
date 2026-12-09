// 09/12: o PDF do romaneio da Nutry veio com 22 cargas (661 NFs) do dia
// anterior, ja' entregues e fora da escala do dia. Em 04/12 e 05/12 tambem:
// entravam como pendentes e a taxa oficial caiu de ~95% para 89,4% e 87,8%.
// O romaneio guardado nao muda; a carga repetida so' nao entra na conta.
import { createServiceClient } from '@/lib/supabase/service'
import { PAO_PREFIXO } from './constants'
import type { LinhaEscala, LinhaRomaneio } from './types'

/** Dias para tras olhados (cobre domingo e feriado colado). */
export const DIAS_ANTERIORES = 3
/** Abaixo disso a carga pode ter voltado para a rua de verdade: fica. */
export const FRACAO_MIN_ENTREGUE = 0.8

export type NfAnterior = { carga: string; nf: string; entregue: boolean }
export type CargasRepetidas = { romaneio: LinhaRomaneio[]; cargas: string[]; nfs: number }

/** Cargas do romaneio que a escala do dia nao tem. Sem escala nao da' pra saber: nenhuma. */
export function cargasForaDaEscala(romaneio: LinhaRomaneio[], escala: LinhaEscala[]): string[] {
  if (escala.length === 0) return []
  const naEscala = new Set(escala.map(e => e.carga))
  return [...new Set(romaneio.map(l => l.carga))].filter(c => c && !c.startsWith(PAO_PREFIXO) && !naEscala.has(c))
}

/** Tira a carga que esta' fora da escala, ja' veio INTEIRA em dia anterior e
 *  ja' foi entregue (>= 80% das NFs). As tres condicoes juntas. */
export function separarCargasRepetidas(romaneio: LinhaRomaneio[], escala: LinhaEscala[], anteriores: NfAnterior[]): CargasRepetidas {
  const entregue = new Map<string, boolean>()
  for (const a of anteriores) {
    const k = `${a.carga}::${a.nf}`
    entregue.set(k, (entregue.get(k) ?? false) || a.entregue)
  }
  const cargas = cargasForaDaEscala(romaneio, escala).filter(carga => {
    const antes = romaneio.filter(l => l.carga === carga).map(l => entregue.get(`${carga}::${l.nf}`))
    return antes.every(v => v !== undefined) && antes.filter(Boolean).length >= FRACAO_MIN_ENTREGUE * antes.length
  })
  // Nunca esvazia o dia: romaneio inteiro repetido e' arquivo errado, nao repeticao.
  if (cargas.length === 0 || cargas.length === new Set(romaneio.map(l => l.carga)).size) return { romaneio, cargas: [], nfs: 0 }
  const fora = new Set(cargas)
  const resto = romaneio.filter(l => !fora.has(l.carga))
  return { romaneio: resto, cargas, nfs: romaneio.length - resto.length }
}

const diasAntes = (data: string, n: number) => {
  const d = new Date(`${data}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() - n)
  return d.toISOString().slice(0, 10)
}

type PlacaGravada = { nfs?: { nf: string; carga: string; situacao: string }[] }

/** Situacao das NFs nos dias anteriores (ultimo calculo do Ao vivo). Lanca se a leitura falhar. */
export async function lerNfsAnteriores(data: string): Promise<NfAnterior[]> {
  const { data: dias, error } = await createServiceClient().from('kpi_ao_vivo_calculo')
    .select('placas:resultado->placas').eq('cliente', 'nutrimax').lt('data', data).gte('data', diasAntes(data, DIAS_ANTERIORES))
  if (error) throw new Error(error.message)
  return ((dias ?? []) as unknown as { placas: PlacaGravada[] | null }[])
    .flatMap(d => d.placas ?? []).flatMap(p => p.nfs ?? [])
    .map(n => ({ carga: n.carga, nf: n.nf, entregue: n.situacao === 'entregue' }))
}

/** So' consulta o banco quando ha' carga fora da escala. */
export async function tirarCargasRepetidas(
  entrada: { data: string; romaneio: LinhaRomaneio[]; escala: LinhaEscala[] },
  aoFalhar: () => void,
  ler: (data: string) => Promise<NfAnterior[]> = lerNfsAnteriores,
): Promise<CargasRepetidas> {
  if (cargasForaDaEscala(entrada.romaneio, entrada.escala).length === 0) return { romaneio: entrada.romaneio, cargas: [], nfs: 0 }
  try {
    return separarCargasRepetidas(entrada.romaneio, entrada.escala, await ler(entrada.data))
  } catch (err) {
    console.error(`[KPI ${entrada.data}] cargas repetidas: dias anteriores não lidos:`, err)
    aoFalhar()
    return { romaneio: entrada.romaneio, cargas: [], nfs: 0 }
  }
}
