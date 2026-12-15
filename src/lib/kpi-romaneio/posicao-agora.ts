import { buscarFrota } from '@/lib/unitrac-api'
import { buscarPosicoesPorCv } from '@/lib/unitrac-api/posicoes'
import { buscarFrotaRioQuality } from '@/lib/kpi-rioquality/frota'
import { COD_USER_NUTRIMAX } from './constants'
import type { ClienteAoVivo } from './ao-vivo-servico'

// Frota (placa -> cv da Unitrac) e posicao de agora, com cache: a tela ao vivo
// consulta a cada 60 s, nao importa quantas pessoas estejam olhando.
const frotaCache = new Map<ClienteAoVivo, { em: number; cvPorPlaca: Map<string, string> }>()

export async function cvDaPlaca(cliente: ClienteAoVivo, placa: string): Promise<string | null> {
  const c = frotaCache.get(cliente)
  if (!c || Date.now() - c.em > 10 * 60_000) {
    // F1-12: frota da RQ ilegivel lanca; aqui vira "sem posicao" e nao entra
    // no cache -- a proxima chamada tenta de novo.
    if (cliente === 'rioquality') {
      const frota = await buscarFrotaRioQuality().catch(() => null)
      if (!frota) return null
      frotaCache.set(cliente, { em: Date.now(), cvPorPlaca: frota })
    } else {
      const cvPorPlaca = new Map((await buscarFrota(COD_USER_NUTRIMAX)).map(v => [v.placaNorm, v.cv] as [string, string]))
      frotaCache.set(cliente, { em: Date.now(), cvPorPlaca })
    }
  }
  return frotaCache.get(cliente)!.cvPorPlaca.get(placa) ?? null
}

const posCache = new Map<string, { em: number; pos: { lat: number; lng: number } | null }>()

/** Posicao de agora por placa (cache de 30 s por placa). Falha da Unitrac:
 *  placa fica sem posicao (o aviso segue como o calculo deixou). */
export async function posicoesAgora(cliente: ClienteAoVivo, placas: string[]): Promise<Map<string, { lat: number; lng: number }>> {
  const out = new Map<string, { lat: number; lng: number }>()
  const faltam: { placa: string; cv: string }[] = []
  for (const placa of placas) {
    const c = posCache.get(`${cliente}:${placa}`)
    if (c && Date.now() - c.em < 30_000) { if (c.pos) out.set(placa, c.pos); continue }
    const cv = await cvDaPlaca(cliente, placa).catch(() => null)
    if (cv) faltam.push({ placa, cv })
  }
  if (!faltam.length) return out
  const posicoes = await buscarPosicoesPorCv(faltam.map(f => f.cv)).catch(() => null)
  if (!posicoes) return out
  for (const { placa, cv } of faltam) {
    const p = posicoes.get(cv)
    const pos = p?.lat != null && p?.lng != null ? { lat: p.lat, lng: p.lng } : null
    posCache.set(`${cliente}:${placa}`, { em: Date.now(), pos })
    if (pos) out.set(placa, pos)
  }
  return out
}
