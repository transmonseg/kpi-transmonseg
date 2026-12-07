// 07/12 (grupo KPI, 0J15/9E67): placa que já rodou aparece sem horário de
// saída e, recalculando depois, a saída volta (RQP0D68 28/11 e 30/11 também).
// Falha intermitente e silenciosa -- este aviso grava no log do tick, a cada
// ciclo, as placas rodando sem saída e o que a ponte do monitoramento diz
// delas NAQUELE momento, pra pegar a causa no ato. Só diagnóstico: não muda
// nenhum número.
import { buscarHorariosBase } from './base-horarios'

const KM_MINIMO_RODOU = 1

type PlacaResumo = { placa: string; saidaBase: string | null; km: number | null; feitas: number }

/** Placas que comprovadamente saíram pra rua (km ou entrega) mas estão sem saída. */
export function placasRodandoSemSaida(placas: PlacaResumo[]): PlacaResumo[] {
  return placas.filter(p => !p.saidaBase && ((p.km ?? 0) >= KM_MINIMO_RODOU || p.feitas > 0))
}

const hhmm = (iso: string | null) => (iso ? iso.slice(11, 16) : 'vazia')

/** Linha de log por placa: "RQP0D68 (km 106.7, 23 feitas) ponte agora: 06:59". */
export async function avisoSaidaVazia(
  placas: PlacaResumo[],
  data: string,
  consultar: typeof buscarHorariosBase = buscarHorariosBase,
): Promise<string | null> {
  const sem = placasRodandoSemSaida(placas)
  if (sem.length === 0) return null
  let ponte: Awaited<ReturnType<typeof buscarHorariosBase>> | null = null
  try { ponte = await consultar(sem.map(p => p.placa), data) } catch { ponte = null }
  const partes = sem.map(p => {
    const h = ponte?.get(p.placa)
    const agora = ponte == null ? 'ponte falhou' : h ? hhmm(h.saidaBase) : 'placa fora da resposta'
    return `${p.placa} (km ${p.km ?? '-'}, ${p.feitas} feitas) ponte agora: ${agora}`
  })
  return `saida vazia em placa que rodou: ${partes.join('; ')}`
}
