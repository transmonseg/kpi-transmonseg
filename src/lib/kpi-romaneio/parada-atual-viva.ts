import { haversine } from '@/lib/utils/geo'

// 15/12 (RQU7G48, CREMOJU): o aviso "+1 h no cliente" vem do calculo de 10 em
// 10 min e a parada so' fecha 5 min depois do ultimo sinal -- o carro saia e
// o relogio seguia ate ~12 min. A rota da tela (consultada a cada 60 s) olha a
// posicao de agora e tira quem ja saiu do ponto da parada.
export const RAIO_SAIU_DA_PARADA_M = 150

type ParadaAtual = { inicio: string; nf: string | null; cliente: string | null; lat?: number | null; lng?: number | null } | null | undefined
type ComParadas = { marca?: string; calculadoEm?: string; placas: { placa: string; paradaAtual?: ParadaAtual }[] }

export function placasComParadaAtual(r: ComParadas): string[] {
  return r.placas.filter(p => p.paradaAtual).map(p => p.placa)
}

export function tirarQuemSaiuDaParada<R extends ComParadas>(r: R, posicaoAgora: Map<string, { lat: number; lng: number }>): R {
  const saiu: string[] = []
  const placas = r.placas.map(p => {
    const pa = p.paradaAtual
    const pos = posicaoAgora.get(p.placa)
    if (!pa || pa.lat == null || pa.lng == null || !pos) return p
    if (haversine(pa.lat, pa.lng, pos.lat, pos.lng) <= RAIO_SAIU_DA_PARADA_M) return p
    saiu.push(p.placa)
    return { ...p, paradaAtual: null }
  })
  if (!saiu.length) return r
  // A marca muda para a tela nao reaproveitar o resultado antigo (?tenho=).
  return { ...r, placas, marca: `${r.marca ?? r.calculadoEm ?? ''}|saiu:${saiu.join(',')}` }
}
