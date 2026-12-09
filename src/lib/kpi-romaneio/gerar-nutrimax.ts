// Calculo do KPI da Nutry Max a partir dos dados ja' lidos (escala, romaneio,
// pao) -- UNICO codigo usado pela rota /api/kpi/nutrimax/gerar, pelo script
// de regeracao e pelo KPI ao vivo (spec 2026-10-06-kpi-ao-vivo-design.md).
// Movido da rota em 06/10 sem mudanca de comportamento: a rota e' a referencia.
import { tirarCargasRepetidas } from './cargas-repetidas'
import { buscarFrota, normPlaca } from '@/lib/unitrac-api'
import { haversine } from '@/lib/utils/geo'
import type { UnitracParadaRow } from '@/lib/kpi/matcher'
import { hojeBR } from '@/lib/data-br'
import { geocodificarEnderecosComInfo } from '@/lib/kpi-romaneio/geocode'
import { reposicionarPorAncoras } from '@/lib/kpi-romaneio/geocode-ancoras'
import { chaveCacheEndereco, enderecosColididosPorCoordenada } from '@/lib/kpi-romaneio/endereco-cep'
import { buscarAlvosDoDia, buscarParadasDoDia, resolverParadas } from '@/lib/kpi-romaneio/unitrac'
import { anexarCoordenadaCadastro, montarMenorDistanciaTrajetoPorNf, consumirFalhasPonte, comContagemDePonte } from '@/lib/kpi-romaneio/base-horarios'
import { ajustarChegadaAposUltimaEntrega } from '@/lib/kpi-romaneio/fim-rota'
import { alvosDaData } from '@/lib/kpi-romaneio/alvos-data'
import { alvosEfetivos } from '@/lib/kpi-romaneio/alvos-snapshot'
import { paradasEfetivas, lerSnapshotParadas, mesclarParadas } from '@/lib/kpi-romaneio/paradas-snapshot'
import { detectarDescasamentos, detectarMotoristaMultiplasPlacas, detectarCargaMultiRegiao, detectarRomaneioSemNf } from '@/lib/kpi-romaneio/avisos'
import { duplicadoDaEscala } from '@/lib/kpi-romaneio/escala-duplicado'
import { montarVisitas } from '@/lib/kpi-romaneio/visitas'
import { agregarPorCarga, montarDetalheEntregas, calcularDiaEmAndamento, contarConfirmadasPorCarga, chaveEndereco } from '@/lib/kpi-romaneio/agregacao'
import { calcularKmPercorrido } from '@/lib/kpi-romaneio/km'
import { gerarKpiRomaneioXlsx, cargasEscalaDivergenteInteira, avisosForaDaConta } from '@/lib/kpi-romaneio/gerador-xlsx'
import { detectarTrocasProvaveis } from '@/lib/kpi-romaneio/troca-placa'
import { aplicarTrocasDePlaca, buscarTrocasDoDia } from '@/lib/kpi-romaneio/trocas-placa'
import { aplicarLocaisClientes, buscarLocaisClientes, marcarPontosCorroborados, nfsBarradasPelaTrava } from '@/lib/kpi-romaneio/locais-clientes'
import { lerCacheDia, gravarCacheDia } from '@/lib/kpi-romaneio/cache-dia'
import { COD_USER_NUTRIMAX, EMPRESA_NUTRIMAX, foraDoAlcanceApi, LIMITE_CONCORRENCIA_PLACAS, PAO_PREFIXO } from '@/lib/kpi-romaneio/constants'
import { mapComLimite } from '@/lib/kpi-romaneio/concorrencia'
import { buscarResolucoes, aplicarResolucoes } from '@/lib/kpi-romaneio/resolucoes'
import { conferirParadaForaDoEndereco, verificarTerritorioNaPonte } from '@/lib/kpi-romaneio/parada-fora-do-endereco'
import { resolverAliasPlacas, buscarHorariosBaseComAlias, montarCvPorPlaca, aplicarAliasEmConjunto, placasAliasDaFrota } from '@/lib/kpi-romaneio/alias-placa'
import { buscarPlacasSemRastreador, placasSemRastreadorNoDia, placasProvisoriasNoDia, montarTemRastreadorPorPlaca, placasSemSinalComTrava, avaliarRastreadoresNoDia } from '@/lib/kpi-romaneio/placas-sem-rastreador'
import { marcarSituacaoPlaca } from '@/lib/kpi-romaneio/placa-situacao'
import { logarNfDuplicadaNaMesmaPlaca } from '@/lib/kpi-romaneio/nf-duplicada'
import type { LinhaGeocodificada, LinhaKpiRomaneio, LinhaDetalheEntrega, Visita } from '@/lib/kpi-romaneio/types'
import type { LinhaEscala, LinhaRomaneio, AvisoDescasamento } from '@/lib/kpi-romaneio/types'
import type { ResultadoGeocode } from '@/lib/kpi-romaneio/geocode'

const FONTES_VERIFICADAS = new Set(['manual', 'verificacao_manual', 'cadastro_unitrac'])
const CLIENTE_LOCAIS = 'nutrimax'

// Fix 12/09 (Finding 8): `motivo` chega da ponte HTTP/cache como `string`
// solto (ResultadoGeocode em geocode.ts) -- narrow explicito pro union real
// de LinhaGeocodificada['geoMotivo'] em vez de crashar o build ou usar `as`
// as cegas. Qualquer valor fora dos dois conhecidos vira undefined (mesmo
// fail-open do resto do arquivo: motivo desconhecido nao sustenta rotulo).
/** GEO-13 (auditoria 20/10; revisao final 23/10): a ancora busca a rua pelo
 *  nome, sem municipio/bairro -- o ponto resgatado e' uma aproximacao e nunca
 *  pode sair confiavel (senao vira ENTREGUE/NAO FOI por coincidencia de nome).
 *  Linha colidida (varios enderecos no mesmo ponto) sem resgate mantem o
 *  ponto, mas nunca como exato/interpolado (pontoConfirmado). */
export function aplicarResgateAncora(linha: LinhaGeocodificada, resgate: { lat: number; lng: number } | null, colidida: boolean): LinhaGeocodificada {
  if (resgate) return { ...linha, lat: resgate.lat, lng: resgate.lng, geoConfiavel: false, geoPrecisao: 'rua' }
  if (colidida && linha.lat != null) return { ...linha, geoPrecisao: 'rua' }
  return linha
}

// Regra B: "identico" = mesma coordenada, com folga so' pro arredondamento
// (a Unitrac devolve 6 casas; 1 m cobre a diferenca de formatacao).
const PONTO_IDENTICO_M = 1

/** Regra B (diagnostico 24/10, RQV9E37/2388087 DECK GRILL 24/09): marca a NF
 *  cujo ponto veio do cadastro Unitrac (geoFonte 'cadastro_unitrac') e, na
 *  coordenada FINAL (depois dos locais aprendidos e do resgate), e' identico
 *  ao de outro cliente da mesma placa no dia, com OUTRO endereco (rua+numero,
 *  chaveEndereco). E' cadastro generico da Unitrac (o mesmo ponto para varios
 *  clientes em lugares diferentes): nao identifica o cliente. Lojas do mesmo
 *  endereco (shopping, quiosques da mesma orla S/N) dividem o ponto do predio
 *  de verdade e nao contam (dry run 20/10: 15 entregas reais derrubadas sem
 *  essa condicao). Comparar no geoPorEndereco deixaria passar o local
 *  aprendido que repete o mesmo ponto. */
export function marcarPontoUnitracRepetido(linhas: LinhaGeocodificada[]): LinhaGeocodificada[] {
  const mesmoCliente = (a: LinhaGeocodificada, b: LinhaGeocodificada) => {
    const ca = a.clienteCodigo?.trim(), cb = b.clienteCodigo?.trim()
    return !!ca && !!cb && ca === cb
  }
  // rua+numero sem acento; "AMÉRICAS , 4666" = "AMERICAS, 4666".
  const ruaNumero = (e: string) => chaveEndereco(e).replace(/\s*,\s*/g, ', ')
  return linhas.map(l => {
    if (l.geoFonte !== 'cadastro_unitrac' || l.lat == null || l.lng == null) return l
    const chave = ruaNumero(l.endereco)
    const repetido = linhas.some(o => o !== l && normPlaca(o.placa) === normPlaca(l.placa) && !mesmoCliente(o, l)
      && ruaNumero(o.endereco) !== chave
      && o.lat != null && o.lng != null && haversine(o.lat, o.lng, l.lat as number, l.lng as number) <= PONTO_IDENTICO_M)
    return repetido ? { ...l, pontoUnitracRepetido: true } : l
  })
}

/** Linha do romaneio com o geocode do dia. GEO3-06 (auditoria 03/11): sem
 *  geocode a NF sai NAO confiavel (antes `?? true`, e o local aprendido de
 *  outro endereco do mesmo codigo virava ponto confiavel). */
export function linhaComGeocode(l: LinhaRomaneio, g: { lat: number; lng: number; confiavel?: boolean; motivo?: string; fonte?: string; precisao?: LinhaGeocodificada['geoPrecisao'] } | null): LinhaGeocodificada {
  return { ...l, lat: g?.lat ?? null, lng: g?.lng ?? null, geoConfiavel: g ? (g.confiavel ?? true) : false, geoMotivo: narrowGeoMotivo(g?.motivo), geoSemFonte: g != null && !g.fonte, geoVerificadoManual: g != null && FONTES_VERIFICADAS.has(g.fonte ?? ''), ...(g?.precisao ? { geoPrecisao: g.precisao } : {}), ...(g?.fonte ? { geoFonte: g.fonte } : {}) }
}

export function narrowGeoMotivo(motivo: string | undefined): 'municipio_divergente' | 'bairro_divergente' | undefined {
  return motivo === 'municipio_divergente' || motivo === 'bairro_divergente' ? motivo : undefined
}

function agrupar<T>(itens: T[], chave: (item: T) => string): Map<string, T[]> {
  const mapa = new Map<string, T[]>()
  for (const item of itens) {
    const k = chave(item)
    const arr = mapa.get(k)
    if (arr) arr.push(item)
    else mapa.set(k, [item])
  }
  return mapa
}

/** Entrada invalida pra gerar (ex.: romaneio principal sem nenhuma linha) --
 *  a rota devolve 422 com a mensagem; o script sai com erro. */
export class ErroEntradaKpi extends Error {}

export type EntradaKpiNutrimax = {
  data: string
  escala: LinhaEscala[]
  romaneio: LinhaRomaneio[]
  pao: { linhas: LinhaRomaneio[]; escala: LinhaEscala[] }
  /** Escala de Rota foi enviada (sem ela, nenhum aviso sem_escala). */
  escalaEnviada: boolean
  /** Romaneio do Pao foi enviado. */
  paoEnviado: boolean
}

/** Ganchos de experimento do script de regeracao -- a rota nunca usa. */
export type OpcoesKpiNutrimax = {
  sobreporGeo?: (geoPorEndereco: Map<string, ResultadoGeocode>) => void
  semCadastroUnitrac?: boolean
  /** Ignora o cadastro de locais dos clientes (comparação antes/depois). */
  semLocaisClientes?: boolean
  /** Pode devolver as sugestoes de troca do F1-04 (Ao vivo): a placa fora da
   *  frota (D-03) leva a placa provavel no rotulo da planilha. */
  aoMontarDetalhe?: (x: { romaneioGeo: LinhaGeocodificada[]; detalhe: LinhaDetalheEntrega[]; paradasPorPlaca: Map<string, UnitracParadaRow[]>; menorDistanciaTrajetoPorNf: Map<string, number>; frota: string[] }) => void | { sugestoesTroca?: { carga: string; placaEscala: string; placaSugerida: string }[] }
}

export type ResultadoKpiNutrimax = {
  xlsx: Buffer
  /** Ja' com as resolucoes manuais aplicadas. */
  detalhe: LinhaDetalheEntrega[]
  /** Consistentes com o detalhe (NF CONFIRMADAS = ENTREGUE das abas). */
  linhasKpi: LinhaKpiRomaneio[]
  avisos: AvisoDescasamento[]
  qtdCargasNutry: number
  /** F1-11 (KN-08): a conferencia de territorio nao respondeu (rotulos
   *  "CORRIGIR CADASTRO" podem faltar; a taxa nao muda). */
  territorioIndisponivel?: boolean
}

/** F1-07: paradas cruas da Unitrac (API, mais o snapshot quando o dia já
 *  passou) só das placas com NF barrada pela trava de 15 km. Nunca grava: o
 *  snapshot é lido, não salvo. Placa com grafia O/0 ou I/1 na frota consulta
 *  todas as grafias (mesma regra de resolverAliasPlacas). */
async function paradasCruasParaTrava(
  placas: string[],
  todasPlacas: string[],
  frota: { cv: string; placaNorm: string }[],
  data: string,
  paradasDaPlaca: (cv: string, placaNorm: string) => Promise<UnitracParadaRow[]>,
): Promise<Map<string, UnitracParadaRow[]>> {
  const alias = resolverAliasPlacas(todasPlacas, frota.map(v => v.placaNorm))
  const snap = data < hojeBR() ? await lerSnapshotParadas('nutrimax', data) : new Map<string, UnitracParadaRow[]>()
  const out = new Map<string, UnitracParadaRow[]>()
  for (const p of placas) {
    const grafias = new Set([p, ...(alias.get(p) ?? [])])
    const cvs = [...new Set(frota.filter(v => grafias.has(v.placaNorm)).map(v => v.cv))]
    const daApi = (await Promise.all(cvs.map(cv => paradasDaPlaca(cv, p)))).flat()
    const doSnap = snap.get(p) ?? []
    out.set(p, doSnap.length ? mesclarParadas(doSnap, daApi) : daApi)
  }
  return out
}

/** KPI-05: cada geracao com o proprio contador de falhas da ponte. */
export function gerarKpiNutrimax(entrada: EntradaKpiNutrimax, opcoes?: OpcoesKpiNutrimax): Promise<ResultadoKpiNutrimax> {
  return comContagemDePonte(() => gerarKpiNutrimaxNaGeracao(entrada, opcoes))
}

async function gerarKpiNutrimaxNaGeracao(entrada: EntradaKpiNutrimax, opcoes?: OpcoesKpiNutrimax): Promise<ResultadoKpiNutrimax> {
  const data = entrada.data
  // Tempo por etapa (06/10, "a geração demora" é a maior reclamação): vai pro log.
  const tempos: [string, number][] = []
  let t0 = Date.now()
  const marcar = (etapa: string) => { const agora = Date.now(); tempos.push([etapa, agora - t0]); t0 = agora }
  let { escala, romaneio } = entrada
  let resultadoPao = entrada.pao
  // Achado real 12/09: esta trava existia porque a UNICA fonte de parada era
  // o feed da Unitrac (48h). Isso impedia reprocessar qualquer dia passado --
  // inclusive pra medir o efeito de uma correcao de geocode, que foi
  // exatamente o que travou a reauditoria do dia 10/09. Agora ha fonte
  // permanente: o monitoramento guarda posicao continua e a ponte deriva as
  // paradas dela (ver derivarParadas / paradasDaPonte). Data antiga passa a
  // ser permitida; se nem a ponte tiver dado daquele dia, cada placa fica
  // sem parada e o relatorio sai com as NFs sem confirmacao por GPS -- o
  // mesmo fail-open do resto do pipeline, nunca um erro seco.
  const foraDaJanelaUnitrac = foraDoAlcanceApi(data, hojeBR())
  if (foraDaJanelaUnitrac) {
    console.warn(`[kpi/nutrimax] data ${data} fora da janela de 48h da Unitrac -- usando paradas derivadas do historico do monitoramento`)
  }

  // GN-06 (auditoria 20/10): leitura que falha nao some calada -- vira aviso.
  const fontesIndisponiveis: NonNullable<AvisoDescasamento['fonte']>[] = []
  // 09/12: carga de dia anterior, ja' entregue, que veio de novo no PDF.
  const repetidas = await tirarCargasRepetidas({ data, romaneio, escala: entrada.escalaEnviada ? escala : [] }, () => fontesIndisponiveis.push('dias_anteriores'))
  romaneio = repetidas.romaneio
  if (repetidas.cargas.length > 0) console.warn(`[KPI ${data}] ${repetidas.cargas.length} carga(s) de dia anterior fora da conta (${repetidas.nfs} NFs): ${repetidas.cargas.join(', ')}`)
  // Troca de placa informada pela operação (tela Placas do dia, 05/10).
  const trocas = await buscarTrocasDoDia(EMPRESA_NUTRIMAX, data, () => fontesIndisponiveis.push('trocas_placa'))
  if (trocas.length > 0) {
    ;({ romaneio, escala } = aplicarTrocasDePlaca(romaneio, escala, trocas))
    const pao = aplicarTrocasDePlaca(resultadoPao.linhas, resultadoPao.escala, trocas)
    resultadoPao = { ...resultadoPao, linhas: pao.romaneio, escala: pao.escala }
  }
  marcar('trocas')
  const escalaCompleta = [...escala, ...resultadoPao.escala]
  const romaneioCompleto = [...romaneio, ...resultadoPao.linhas]

  // Fix (revisao final de branch 15/09, Important 4): esta guarda e' sobre o
  // Romaneio de Entrega DA NUTRY MAX especificamente (o unico documento
  // obrigatorio). Checar `romaneioCompleto` deixava um romaneio principal
  // totalmente irreconhecivel passar em silencio so' porque o pao trouxe
  // alguma linha -- exatamente o caso em que o operador mais precisa do
  // aviso. Continua valendo mesmo com o pao enviado.
  if (romaneio.length === 0) {
    throw new ErroEntradaKpi('Nenhuma linha reconhecida no Romaneio de Entrega — confira se o PDF é o "Romaneio de Entrega" da Nutry Max.')
  }

  // Geocodifica todos os endereços únicos do dia numa única chamada em
  // lote -- eficiência e respeito ao rate-limit da cascata do lado do
  // monitoramento (ver src/lib/kpi-romaneio/geocode.ts).
  const enderecosUnicos = [...new Set(romaneioCompleto.map(l => l.endereco))]
  const { resultados: resultadosGeo, parciais: geocodeParciais } = await geocodificarEnderecosComInfo(enderecosUnicos, { validarTerritorio: true })
  marcar('geocode')
  const geoPorEndereco = new Map(enderecosUnicos.map((e, i) => [e, resultadosGeo[i]]))
  opcoes?.sobreporGeo?.(geoPorEndereco)

  // Task 2 (plano 2026-09-30, item 4): geoSemFonte = cache sem `fonte` (ver guarda 4 da parada proxima em agregacao.ts).
  const romaneioGeo: LinhaGeocodificada[] = romaneioCompleto.map(l => linhaComGeocode(l, geoPorEndereco.get(l.endereco) ?? null))

  // Cache do dia (06/10): paradas da Unitrac por placa reaproveitadas entre
  // gerações (4 min hoje, 6 h dia passado) -- era metade do tempo da geração.
  // F1-07: definido aqui (antes era depois da ponte) porque a trava de 15 km
  // do local aprendido pode precisar das paradas da placa antes da ponte; o
  // que for buscado aqui é reaproveitado no laço das paradas, sem 2a chamada.
  const cacheParadas = await lerCacheDia<UnitracParadaRow[]>('paradas', data, hojeBR())
  const paradasNovas = new Map<string, UnitracParadaRow[]>()
  const paradasDaPlaca = async (cv: string, placaNorm: string): Promise<UnitracParadaRow[]> => {
    const k = `${cv}|${placaNorm}`
    const c = cacheParadas.get(k) ?? paradasNovas.get(k)
    if (c) return c
    const p = await buscarParadasDoDia(cv, placaNorm, data, 48)
    paradasNovas.set(k, p)
    return p
  }
  let frotaPromise: ReturnType<typeof buscarFrota> | null = null
  const obterFrota = () => (frotaPromise ??= buscarFrota(COD_USER_NUTRIMAX))

  // Cadastro de locais dos clientes (05/10, scripts/aprender-locais-clientes.ts):
  // cliente com coordenada aprendida/corrigida usa ela, nao o geocode do texto
  // (que muda quando o endereco vem escrito diferente). Quem recebeu local fica
  // fora do resgate por ancora abaixo -- ja' esta' no lugar certo.
  const nfsComLocal = new Set<string>()
  if (!opcoes?.semLocaisClientes) {
    const locais = await buscarLocaisClientes(CLIENTE_LOCAIS, () => fontesIndisponiveis.push('locais_clientes'))
    // F1-07 (KN-04 parte 1): NF com geocode NAO confiavel barrada pela trava
    // de 15 km -- busca as paradas cruas da propria placa (API + snapshot, sem
    // gravar nada) pra ver se ela parou no ponto aprendido. Falha aqui so'
    // mantem a trava (comportamento antigo).
    const barradas = nfsBarradasPelaTrava(romaneioGeo, locais)
    let paradasPropriasPorPlaca: Map<string, UnitracParadaRow[]> | undefined
    if (barradas.length > 0) {
      try {
        paradasPropriasPorPlaca = await paradasCruasParaTrava(
          [...new Set(barradas.map(l => normPlaca(l.placa)))].filter(p => p !== ''),
          [...new Set(romaneioGeo.map(l => normPlaca(l.placa)))].filter(p => p !== ''),
          await obterFrota(), data, paradasDaPlaca,
        )
      } catch (err) {
        console.error(`[KPI ${data}] paradas para a trava de 15 km indisponiveis (trava mantida):`, err)
      }
    }
    const { linhas, aplicados } = aplicarLocaisClientes(romaneioGeo, locais, paradasPropriasPorPlaca)
    const destravadas = barradas.filter(l => aplicados.includes(l.nf))
    if (destravadas.length) console.warn(`[KPI ${data}] F1-07: ponto aprendido usado apesar da trava de 15 km (parada da propria placa no ponto): ${destravadas.map(l => `${l.nf}/${normPlaca(l.placa)}`).join(', ')}`)
    romaneioGeo.splice(0, romaneioGeo.length, ...marcarPontosCorroborados(linhas, locais))
    aplicados.forEach(nf => nfsComLocal.add(nf))
  }

  // Item 5 (achado real 10-09, auditoria com a Ana): port do Passo 7 do motor
  // de geolocalizacao universal (ver kpi-rioquality/pipeline.ts, formato
  // completo) -- endereco que a cascata precisa nao resolveu de jeito
  // nenhum (sem_candidato, lat==null) tenta de novo usando como ANCORA as
  // coordenadas de OUTRAS entregas da MESMA placa/dia que ja' resolveram.
  //
  // Item 5.2 (achado real, colapso de via longa -- Icaraí/RQV3G18/TOS0G53,
  // mesmo padrao em 3 dias auditados com a Ana): quando o CNEFE nao acha o
  // numero da casa numa rua longa, ele cai pro CENTRO da rua inteira --
  // enderecos DIFERENTES (numeros diferentes) geocodificam pro MESMO ponto
  // exato. Isso nao e' sem_candidato (lat != null, confiavel = true) nem e'
  // pego pelo guard territorial (bairro/municipio batem, so' a precisao e'
  // ruim) -- nenhum mecanismo cobria esse caso. Detecta colisao agrupando
  // enderecos UNICOS por coordenada: 2+ enderecos DIFERENTES no mesmo
  // lat/lng exato e' assinatura de colapso (coincidencia real exigiria
  // precisao de ponto flutuante identica, praticamente impossivel), nunca
  // dois clientes genuinamente vizinhos. Entra no MESMO resgate por ancora
  // do item 5 -- so' entra quem tem pelo menos 1 ancora na propria placa
  // (placa com tudo sem_candidato/colidido nao tem com que comparar), e a
  // ancora nunca pode ser outra linha colidida (ponto colapsado nao serve
  // de referencia). Fail-open: erro na ponte devolve null pra todo mundo
  // (ja' tratado dentro de reposicionarPorAncoras), o resto do pipeline
  // segue igual a hoje se o resgate nao achar nada melhor.
  marcar('locais')
  const enderecosColididos = enderecosColididosPorCoordenada(geoPorEndereco)

  const indicePorNf = new Map(romaneioGeo.map((l, i) => [l.nf, i]))
  const precisaResgatePorPlaca = agrupar(
    romaneioGeo.filter(l => !nfsComLocal.has(l.nf) && (l.lat == null || enderecosColididos.has(l.endereco))),
    l => normPlaca(l.placa),
  )
  if (precisaResgatePorPlaca.size > 0) {
    const gruposAncoras = [...precisaResgatePorPlaca.entries()].map(([placaNorm, linhas]) => ({
      id: placaNorm,
      // GEO-13 (auditoria 20/10): so' o nome da rua -- o endereco inteiro
      // ("RUA A, 1 - BAIRRO, CIDADE") nunca casava com o CNEFE (0 candidatos).
      ruas: linhas.map(l => chaveCacheEndereco(l.endereco).split(',')[0].trim()),
      ancoras: romaneioGeo
        .filter((o): o is LinhaGeocodificada & { lat: number; lng: number } =>
          normPlaca(o.placa) === placaNorm && o.lat != null && o.lng != null && !enderecosColididos.has(o.endereco))
        .map(o => ({ lat: o.lat, lng: o.lng })),
    }))
    const resgate = await reposicionarPorAncoras(gruposAncoras)
    for (const [placaNorm, linhas] of precisaResgatePorPlaca) {
      const resultadosResgate = resgate.get(placaNorm) ?? []
      linhas.forEach((l, i) => {
        const idx = indicePorNf.get(l.nf)!
        romaneioGeo[idx] = aplicarResgateAncora(romaneioGeo[idx], resultadosResgate[i] ?? null, enderecosColididos.has(l.endereco))
      })
    }
  }

  marcar('resgate')
  romaneioGeo.splice(0, romaneioGeo.length, ...marcarPontoUnitracRepetido(romaneioGeo))
  const linhasPorPlaca = agrupar(romaneioGeo, l => normPlaca(l.placa))
  // Achado Minor #10 da revisão final do plano do pão (15/09): carga do pão
  // sem CARRO no PDF vira placa '' aqui -- montarDetalheEntregas (linha de
  // detalhe por NF) já curto-circuita incondicionalmente pra essa placa (ver
  // "CARGA SEM PLACA NO ROMANEIO" em agregacao.ts). agregarPorCarga (resumo
  // por carga) NÃO tem essa guarda explícita -- recebe paradasPorPlaca.get('')
  // / horarioBasePorPlaca.get('') normalmente, e só funciona certo na prática
  // porque a ponte nunca retorna dado real pra placa vazia (fica tudo vazio
  // por ausência de dado, não por um curto-circuito dedicado). De qualquer
  // forma, consultar Unitrac/ponte pra ela é trabalho de rede desperdiçado.
  const placasNorm = [...linhasPorPlaca.keys()].filter(p => p !== '')
  logarNfDuplicadaNaMesmaPlaca(linhasPorPlaca)

  // Coordenadas de cada NF geocodificada, pra pedir tambem CHEGADA/SAIDA
  // NA LOJA via a mesma ponte (id = NF, ver base-horarios.ts). Linha sem
  // coordenada (geocode falhou) simplesmente nao entra -- confirmacao
  // dessa NF continua podendo vir so' do Unitrac, sem bloquear nada.
  const pontosPorPlacaBridge = new Map<string, { id: string; lat: number; lng: number }[]>()
  for (const [placaNorm, linhasDaPlaca] of linhasPorPlaca) {
    const pontos = linhasDaPlaca
      .filter((l): l is LinhaGeocodificada & { lat: number; lng: number } => l.lat != null && l.lng != null)
      .map(l => ({ id: l.nf, lat: l.lat, lng: l.lng }))
    if (pontos.length > 0) pontosPorPlacaBridge.set(placaNorm, pontos)
  }

  // Alvos antes da ponte: o cadastro Unitrac (pontoLat/pontoLng) casado por
  // placa+NF vira latAlt/lngAlt de cada ponto (coordenada alternativa).
  const [frota, alvosBrutos] = await Promise.all([
    obterFrota(),
    buscarAlvosDoDia(placasNorm, { comAlias: true }),
  ])
  marcar('frota+alvos')
  const alvos = await alvosEfetivos('nutrimax', data, hojeBR(), alvosDaData(alvosBrutos, data), placasNorm)
  // Achado real 14/09: pede paradas SEMPRE agora, nao so' fora da janela
  // -- a ponte virou fonte primaria (ver resolverParadas em unitrac.ts).
  // Achado 30/09 (RQO9H37 = RQ0-9H37 na frota, ver alias-placa.ts): placa
  // da escala com variante O/0 ou I/1 na frota consulta as duas grafias e
  // fica com a que tem sinal no dia; tudo segue chaveado pela do romaneio.
  const aliasPlacas = resolverAliasPlacas(placasNorm, frota.map(v => v.placaNorm))
  const { horarios: horarioBasePorPlaca, consulta: placaConsulta } = await buscarHorariosBaseComAlias(placasNorm, data, opcoes?.semCadastroUnitrac ? pontosPorPlacaBridge : anexarCoordenadaCadastro(pontosPorPlacaBridge, alvos), true, aliasPlacas)
  const cvPorPlaca = montarCvPorPlaca(frota, placaConsulta)
  // Pedido do usuário 25/08 (nível Benassi): placa sem cv na Unitrac E sem
  // entrada na ponte do monitoramento (nunca respondeu por ela, nem com
  // null) não teve NENHUMA fonte de rastreamento no dia -- ver
  // gerador-xlsx.ts/motivoAusencia.
  // Task 8 (24/09): declaração manual da operação (TTL5J17: tem cv e a
  // ponte respondeu, mas é caminhão sem rastreador de verdade) vence as
  // duas fontes acima -- ver placas-sem-rastreador.ts.
  marcar('ponte monitoramento')
  const declaracoesSemRastreador = await buscarPlacasSemRastreador(EMPRESA_NUTRIMAX, () => fontesIndisponiveis.push('sem_rastreador'))
  const placasSemRastreador = aplicarAliasEmConjunto(placasSemRastreadorNoDia(declaracoesSemRastreador, data), aliasPlacas)
  // D-04 (plano mestre 23/10): placa declarada provisoria (LLD4202) sai da taxa.
  const placasProvisorias = aplicarAliasEmConjunto(placasProvisoriasNoDia(declaracoesSemRastreador, data), aliasPlacas)
  // temRastreadorPorPlaca: montado mais abaixo (depois das paradas/alvos), ver placasSemSinal.

  // Por placa (não por carga -- as paradas GPS do dia cobrem a placa
  // inteira, independente de quantas cargas ela rodou): busca paradas,
  // monta visitas por perímetro próprio e calcula km percorrido. Placa sem
  // correspondência na frota (sem cv) fica sem GPS -- confirmação ainda
  // pode vir só do alvo Unitrac (situacao===1), sem bloquear a carga.
  const paradasPorPlaca = new Map<string, UnitracParadaRow[]>()
  const visitasPorPlaca = new Map<string, Map<string, Visita>>()
  const kmPorPlaca = new Map<string, number | null>()
  // Fix round 1 (revisao 24/09 da Task 10, achado da revisao de codigo):
  // `paradasPorPlaca` (preenchido abaixo) e' o resultado de `resolverParadas`,
  // que PREFERE a ponte do monitoramento e descarta as paradas cruas da
  // Unitrac inteiras sempre que a ponte respondeu e nao houve apagao de sinal
  // detectado -- mesmo quando a ponte tambem congelou sem disparar esse flag
  // (o caso exato que a Task 10 resolve). A busca do horario pelo alvo feito
  // (agregacao.ts, `paradasUnitracCruasPropriaPlaca`) precisa das paradas
  // CRUAS -- `paradasEfetivasPorPlaca`/`paradasEfetivasExtraPorPlaca` abaixo,
  // ANTES de resolverParadas escolher -- guardadas aqui à parte, nunca
  // misturadas com `paradasPorPlaca`.
  const paradasUnitracCruasPorPlaca = new Map<string, UnitracParadaRow[]>()

  // Task 7 (24/09): /stops da Unitrac so' guarda 48h -- gerar um dia depois
  // disso traz paradas incompletas (nuncaSaiuDaBase falso-positivo). Busca a
  // API crua por placa e so' DEPOIS passa pelo snapshot (paradasEfetivas),
  // que mescla com o que o cron noturno ja capturou daquele dia.
  // cacheParadas/paradasDaPlaca: definidos antes do cadastro de locais (F1-07).
  const daUnitracPorPlaca = new Map<string, UnitracParadaRow[]>()
  await mapComLimite(placasNorm, LIMITE_CONCORRENCIA_PLACAS, async placaNorm => {
    const cv = cvPorPlaca.get(placaNorm)
    daUnitracPorPlaca.set(placaNorm, cv ? await paradasDaPlaca(cv, placaNorm) : [])
  })
  // Achado real 25/09 (RQQ5B81/NF 2386225 23/09): fora da janela de 48h, o
  // feed da Unitrac so' cobre o dia inteiro se o snapshot tinha a placa --
  // senao e' retalho e nao pode vencer a ponte (ver resolverParadas).
  const placasNoSnapshot = new Set<string>()
  const unitracCobreODia = (placaNorm: string) => !foraDaJanelaUnitrac || placasNoSnapshot.has(placaNorm)
  marcar('paradas unitrac (romaneio)')
  const paradasEfetivasPorPlaca = await paradasEfetivas('nutrimax', data, hojeBR(), daUnitracPorPlaca, placasNoSnapshot)

  for (const placaNorm of placasNorm) {
    const daUnitrac = paradasEfetivasPorPlaca.get(placaNorm) ?? []
    paradasUnitracCruasPorPlaca.set(placaNorm, daUnitrac)
    // Sem parada nenhuma da Unitrac (dia fora das 48h, ou placa sem cv) mas
    // com parada derivada do historico permanente: usa a da ponte.
    const daPonte = horarioBasePorPlaca.get(placaNorm)?.paradas
    const paradas = resolverParadas(daUnitrac, daPonte, placaNorm, horarioBasePorPlaca.get(placaNorm)?.apagaoDeSinal ?? false, unitracCobreODia(placaNorm))
    paradasPorPlaca.set(placaNorm, paradas)
    visitasPorPlaca.set(placaNorm, montarVisitas(linhasPorPlaca.get(placaNorm) ?? [], paradas, horarioBasePorPlaca.get(placaNorm)?.visitasPorNf))
    kmPorPlaca.set(placaNorm, calcularKmPercorrido(paradas))
  }

  // Achado real 06/09 (grupo KPI AJUSTES, placa TTH-3C94): "carga
  // transferida" (acharParadaDeOutraPlaca em agregacao.ts) so' enxerga
  // placa que aparece no ROMANEIO do dia -- se o caminhao que realmente
  // pegou a carga trocada e' um RESERVA/backup que nao tem NENHUMA NF sua
  // no romaneio (o papel continua no nome do caminhao original), o sistema
  // nunca busca o GPS dele e a troca fica invisivel pros dois lados: o
  // original marca pendente/nao-confirmado, e quem entregou de verdade nao
  // aparece em lugar nenhum. Busca GPS tambem da FROTA INTEIRA da Nutry Max
  // (buscarFrota ja' devolve isso, direto da Unitrac -- sem cadastro
  // manual nosso) so' pra alimentar paradasPorOutraPlaca -- nao cria linha/
  // aba de relatorio pra placa que nao tem NF nenhuma no romaneio
  // (placasNorm continua sendo so' quem apareceu nele).
  // Grafia da frota absorvida por placa da escala (alias) e' o MESMO
  // caminhao -- nunca vira "outra placa" (carga transferida falsa).
  const grafiasAlias = placasAliasDaFrota(aliasPlacas)
  const placasFrotaExtra = frota.map(v => v.placaNorm).filter(p => !paradasPorPlaca.has(p) && !grafiasAlias.has(p))
  const daUnitracExtraPorPlaca = new Map<string, UnitracParadaRow[]>()
  await mapComLimite(placasFrotaExtra, LIMITE_CONCORRENCIA_PLACAS, async placaNorm => {
    const cv = cvPorPlaca.get(placaNorm)
    daUnitracExtraPorPlaca.set(placaNorm, cv ? await paradasDaPlaca(cv, placaNorm) : [])
  })
  await gravarCacheDia('paradas', data, paradasNovas)
  marcar('paradas unitrac (frota extra)')
  const paradasEfetivasExtraPorPlaca = await paradasEfetivas('nutrimax', data, hojeBR(), daUnitracExtraPorPlaca, placasNoSnapshot)
  for (const placaNorm of placasFrotaExtra) {
    const daUnitrac = paradasEfetivasExtraPorPlaca.get(placaNorm) ?? []
    const daPonte = horarioBasePorPlaca.get(placaNorm)?.paradas
    paradasPorPlaca.set(placaNorm, resolverParadas(daUnitrac, daPonte, placaNorm, horarioBasePorPlaca.get(placaNorm)?.apagaoDeSinal ?? false, unitracCobreODia(placaNorm)))
  }

  const alvosPorPlaca = agrupar(opcoes?.semCadastroUnitrac ? [] : alvos, a => a.placaNorm)
  // 29/09 (ordem direta do usuario): placa da escala SEM SINAL NO DIA (ponte
  // com <2 posicoes, nenhuma parada fora da base na Unitrac, nenhum alvo
  // feito) vira SEM RASTREADOR automatico, com o dia encerrado ou em
  // andamento -- nunca "aguardando". Ver placaSemSinalNoDia. Mesmo calculo
  // em route.ts e scripts/gerar-nutrimax-real-arquivo.ts (paridade).
  // Trava (revisao independente 29/09): coletor do monitoramento fora do ar
  // devolve consulta 'ok' porem vazia pra TODA placa -- acima de
  // LIMITE_FRACAO_SEM_SINAL_AUTOMATICO da escala ninguem e' concluido sem
  // sinal (tabela manual segue valendo) e o aviso vai pro log e aba Avisos.
  const travaSemSinal = placasSemSinalComTrava(placasNorm, horarioBasePorPlaca, paradasUnitracCruasPorPlaca, alvosPorPlaca)
  if (travaSemSinal.aviso) console.warn(`[KPI ${data}] ${travaSemSinal.aviso}`)
  const placasSemSinal = travaSemSinal.placas
  const temRastreadorPorPlaca = montarTemRastreadorPorPlaca(placasNorm, cvPorPlaca, horarioBasePorPlaca, placasSemRastreador, placasSemSinal)
  // F2-09 (KN-06, D-05): rastreador com falha no dia (placa) e coletor fora
  // (frota toda). Ponte antiga sem leiturasPorFaixa: nada conclui.
  const avaliacaoRastreadores = avaliarRastreadoresNoDia(placasNorm, horarioBasePorPlaca)

  // Achado real 22/09 (RBG5G18 21/09): quando a ULTIMA volta a base
  // registrada e' na verdade uma volta extra sem entrega (fim da rota --
  // ultima saida com entrega -- veio bem antes dela), CHEGADA CD tem que
  // ser a PRIMEIRA volta a base depois disso, nao a ultima do dia. Muta
  // horarioBasePorPlaca in-place antes de virar chegadaCd em agregarPorCarga.
  // Ruling do controller (revisao final 22/09): so' ajusta quando TODAS as
  // NFs do romaneio da placa (linhasPorPlaca) ja' estao confirmadas.
  const nfsPorPlaca = new Map([...linhasPorPlaca].map(([p, linhas]) => [p, linhas.map(l => l.nf)]))
  await ajustarChegadaAposUltimaEntrega(placasNorm, data, horarioBasePorPlaca, visitasPorPlaca, alvosPorPlaca, nfsPorPlaca, placaConsulta)

  // Cargas vêm do Romaneio -- é a fonte de verdade de quantas cargas
  // existiram no dia. A Escala só complementa (destino/motorista/peso/
  // planejado) quando há correspondência por carga+placa.
  const escalaPorChave = new Map(escalaCompleta.map(e => [`${e.carga}::${e.placaNorm}`, e]))
  const cargasPorChave = agrupar(romaneioGeo, l => `${l.carga}::${normPlaca(l.placa)}`)

  const linhasKpi: LinhaKpiRomaneio[] = [...cargasPorChave.entries()]
    .map(([chave, linhasDaCarga]) => {
      const [carga, placaNorm] = chave.split('::')
      const escalaDaCarga = escalaPorChave.get(chave) ?? null
      return agregarPorCarga(
        carga,
        placaNorm,
        linhasDaCarga,
        escalaDaCarga,
        alvosPorPlaca.get(placaNorm) ?? [],
        visitasPorPlaca.get(placaNorm) ?? new Map(),
        paradasPorPlaca.get(placaNorm) ?? [],
        kmPorPlaca.get(placaNorm) ?? null,
        horarioBasePorPlaca.get(placaNorm),
        temRastreadorPorPlaca.get(placaNorm) ?? false,
        // Task 3 (plano 2026-10-03): "SEM RASTRI" na coluna DUPLICADO da escala
        // (F3-06: nome certo da coluna) vence qualquer fonte de dado e exclui a
        // placa inteira do denominador da TAXA.
        duplicadoDaEscala(escalaDaCarga),
      )
    })
    .sort((a, b) => a.carga.localeCompare(b.carga) || a.placa.localeCompare(b.placa))

  // resumoPorChave (pedido do usuario 25/08): montarDetalheEntregas repete
  // motorista/saidaCd/chegadaCd/tempoOperacaoMin da carga inteira em toda
  // linha de NF -- mesma chave carga+placa usada pra montar linhasKpi acima.
  const resumoPorChave = new Map(linhasKpi.map(l => [`${l.carga}::${l.placa}`, l]))

  // Task 3b (verificacao manual 26/09): NF -> menor distancia do trajeto
  // continuo (agora que a ponte expoe `menorDistanciaM` por visita) --
  // fecha o Concern do relatorio da Task 3 (agregacao.ts). So' o fluxo
  // Nutry Max passa isto pra `montarDetalheEntregas`; Rio Quality
  // (pipeline.ts) continua com o default vazio, intocado.
  const menorDistanciaTrajetoPorNf = montarMenorDistanciaTrajetoPorNf(horarioBasePorPlaca)

  // Aba "Detalhamento" (pedido do usuário 24/08): uma linha por NF/entrega,
  // não só o resumo por carga -- mesma fonte de dado (linhasDaCarga/alvos/
  // visitas) já calculada acima pra agregarPorCarga, só que sem agregar.
  const detalheMontado: LinhaDetalheEntrega[] = [...cargasPorChave.entries()]
    .flatMap(([chave, linhasDaCarga]) => {
      const [carga, placaNorm] = chave.split('::')
      const resumo = resumoPorChave.get(chave)
      return montarDetalheEntregas(
        carga,
        placaNorm,
        linhasDaCarga,
        alvosPorPlaca.get(placaNorm) ?? [],
        visitasPorPlaca.get(placaNorm) ?? new Map(),
        {
          motorista: resumo?.motorista ?? '',
          saidaCd: resumo?.saidaCd ?? null,
          chegadaCd: resumo?.chegadaCd ?? null,
          tempoOperacaoMin: resumo?.tempoOperacaoMin ?? null,
        },
        temRastreadorPorPlaca.get(placaNorm) ?? false,
        paradasPorPlaca,
        // Mesmo valor final ja mostrado no resumo da carga (prefere a
        // ponte de posicao continua real -- ver agregarPorCarga -- em vez
        // do fallback baseado so' em paradas da Unitrac).
        resumo?.kmPercorrido ?? null,
        // Ver comentario de diaEmAndamento/calcularDiaEmAndamento em
        // agregacao.ts: so' "em andamento" quando o relatorio e' de HOJE e
        // essa rota especifica ainda nao retornou pra base (chegadaCd null)
        // -- dia passado com chegadaCd null e' outra coisa (rota que
        // genuinamente nunca voltou), nao deve virar "aguardando".
        calcularDiaEmAndamento(data, resumo?.chegadaCd ?? null),
        // Fix 12/09 (Finding 3): rotulo de ilha (Vila do Abraao) e' so' desta
        // pipeline -- ver comentario de verificarAcessoIlha em agregacao.ts.
        true,
        // Item 3b (spec 2026-09-12): parada curta compartilhada entre
        // enderecos distintos e' so' desta pipeline -- ver comentario de
        // detectarParadaCurtaCompartilhada em agregacao.ts.
        true,
        // Fix round 1 (Task 10): paradas CRUAS da Unitrac da propria placa
        // (pre-resolverParadas) -- ver comentario de
        // paradasUnitracCruasPorPlaca acima.
        paradasUnitracCruasPorPlaca,
        // Revisao final pre-deploy (24/09, item 1): semRastreadorNoDia e o
        // rotulo unificado "SEM RASTREADOR ... NAO CONTABILIZADO" sao so'
        // desta pipeline -- ver tratarSemRastreadorNoDia em agregacao.ts.
        true,
        // Task 1 (plano 2026-09-25, mudanca de requisito -- decisao da
        // operacao): na Nutry Max nao existe "entrega por outra placa" --
        // desativa `acharParadaDeOutraPlaca` de vez, so' desta pipeline. Ver
        // desativarOutraPlaca em agregacao.ts.
        true,
        // Task 2 (plano 2026-09-25, R2): confirma pela parada Unitrac CRUA da
        // PROPRIA placa quando nada mais confirmou -- so' desta pipeline. Ver
        // confirmarPorParadaUnitracPropria em agregacao.ts.
        true,
        // Fix round 2 (revisao de codigo): TODAS as NFs da placa no dia
        // (todas as cargas), nao so' desta carga -- ver todasLinhasDaPlacaNoDia
        // em agregacao.ts.
        linhasPorPlaca.get(placaNorm) ?? [],
        // Task 2 (plano 2026-09-26, verificacao manual 24/09): sinal da ponte
        // (HorarioBase.apagaoDeSinal, ja usado por resolverParadas em
        // unitrac.ts) reaproveitado pra detectar GPS congelado -- so' desta
        // pipeline. Ver apagaoDeSinalPropriaPlaca em agregacao.ts.
        horarioBasePorPlaca.get(placaNorm)?.apagaoDeSinal ?? false,
        // Task 3b (verificacao manual 26/09): NF -> menor distancia do
        // trajeto continuo, ja construido acima (montarMenorDistanciaTrajeto
        // PorNf) -- so' desta pipeline. Ver menorDistanciaTrajetoPorNf em
        // agregacao.ts.
        menorDistanciaTrajetoPorNf,
        // Task 4 (plano 2026-09-26, verificacao manual 24/09): "na Nutry Max
        // nao existe troca de caminhao" -- escala/romaneio com placa
        // provavelmente errada viram pedido de conferencia, nao "NAO FOI"
        // nem "ENTREGUE POR OUTRA PLACA" -- so' desta pipeline. Ver
        // detectarEscalaDivergente em agregacao.ts.
        true,
        // Task 1 (plano 2026-09-26): proximidade fraca vira REVISAR, nunca
        // ENTREGUE -- so' desta pipeline. Ver modoPrecisao em agregacao.ts.
        true,
        // Task 2 (plano 2026-09-26): rodizio de carga inteira vira ROTA
        // EXECUTADA POR OUTRA PLACA -- so' desta pipeline. Ver
        // reconhecerRodizio em agregacao.ts.
        // Desligado 29/09: decisao do usuario/Ana -- nenhuma NF e' confirmada
        // por parada de outro veiculo.
        false,
        // Item 3 (revisao final 26/09): pontos de referencia dos clientes do
        // PROPRIO executor no dia (descarta parada do rodizio explicada por
        // outro cliente dele, ou acima do teto de 4h de permanencia) -- ver
        // linhasPorPlacaNoDia em agregacao.ts.
        linhasPorPlaca,
        // Task 3 (plano 2026-10-03): placa marcada "SEM RASTRI" na escala ->
        // todas as NFs dessa placa recebem rotulo especifico e sao excluidas
        // do denominador da TAXA. Ver placaSemRastriNaEscala em agregacao.ts.
        duplicadoDaEscala(escalaPorChave.get(chave))?.trim().toUpperCase() === 'SEM RASTRI',
        // naoSaiuDaBase: na Nutry Max e' o default (= modoPrecisao = true); passado
        // explicito so' pra poder informar o parametro seguinte.
        true,
        // KM-01 (auditoria 15/10): fracao de leituras atrasadas decide se o
        // rastreador estava vivo. Ver fracaoLeiturasAtrasadas em agregacao.ts.
        (() => {
          const h = horarioBasePorPlaca.get(placaNorm)
          return h?.leiturasTotal && h.leiturasAtrasadas !== undefined ? h.leiturasAtrasadas / h.leiturasTotal : undefined
        })(),
        // F2-09 (D-05): sem NAO FOI nem escala divergente com o rastreador falhando.
        avaliacaoRastreadores.falhas.has(placaNorm),
      )
    })
    .sort((a, b) => a.carga.localeCompare(b.carga) || a.placa.localeCompare(b.placa) || a.nf.localeCompare(b.nf))
  let territorioIndisponivel = false
  // Auditoria 07/10: entregue por parada fora do bairro/municipio do endereco
  // (cadastro Unitrac errado) vira "conferir" -- ver parada-fora-do-endereco.ts.
  const detalheConferido = await conferirParadaForaDoEndereco(detalheMontado, {
    linhaPorNf: new Map(romaneioGeo.map(l => [l.nf, l])),
    alvoPorNf: new Map((opcoes?.semCadastroUnitrac ? [] : alvos).filter(a => a.documento).map(a => [a.documento as string, a])),
    paradasPorPlaca,
    paradasCruasPorPlaca: paradasUnitracCruasPorPlaca,
    data,
  }, verificarTerritorioNaPonte, {
    // F1-11 (KN-08): sem veredito apos as tentativas -> aviso na planilha
    // e no Ao vivo (antes so' console.error, calado).
    aoIndisponivel: () => { territorioIndisponivel = true; fontesIndisponiveis.push('territorio') },
  })
  const detalhe: LinhaDetalheEntrega[] = detalheConferido
  // F1-04: frota vai junto pra sugestao de troca reconhecer placa fora dela.
  const retornoDetalhe = opcoes?.aoMontarDetalhe?.({ romaneioGeo, detalhe, paradasPorPlaca, menorDistanciaTrajetoPorNf, frota: frota.map(v => v.placaNorm) })

  // Aviso agregado de descasamento Escala<->Romaneio (ver spec, secao
  // "Tratamento de erro/ambiguidade") -- aditivo, nunca bloqueia o resto do
  // relatorio. Usa a MESMA chave carga+placa ja calculada acima.
  const cargasRomaneioList = [...cargasPorChave.entries()].map(([chave, linhasDaCarga]) => {
    const [carga, placaNorm] = chave.split('::')
    // Task 2 (plano 2026-09-30, item 2): NFs distintas do Romaneio da carga,
    // comparadas com NF PLANEJADO da Escala -> aviso 'nf_divergente'.
    return { carga, placaNorm, nfsRomaneio: new Set(linhasDaCarga.map(l => l.nf)).size }
  })
  // Achado 10/09: sem Escala nenhuma (escalaBuf null), `escala` fica [] --
  // detectarDescasamentos compararia isso com o Romaneio e marcaria TODA
  // carga como "sem_escala" (79 avisos so' porque o documento nao veio, nao
  // porque tem descasamento de verdade entre os dois). So' roda a checagem
  // quando a Escala de fato foi enviada.
  // Fix (revisao final de branch 15/09, Critical 1): os dois documentos tem
  // escalas INDEPENDENTES -- a Escala de Rota cobre so' as cargas Nutry Max,
  // a escala sintetica do pao cobre so' as cargas PAO-*. Rodar a checagem
  // sobre o conjunto misturado reintroduzia o bug de 10/09 ao contrario:
  // enviando SO' o Romaneio do Pao (sem Escala de Rota), `escalaCompleta`
  // so' tinha a escala do pao e TODA carga Nutry Max voltava a sair
  // "sem_escala". Cada escopo roda contra a sua propria fonte, e so' quando
  // o documento correspondente de fato veio.
  const ehCargaPao = (carga: string) => carga.startsWith(PAO_PREFIXO)
  const avisos = [
    ...(entrada.escalaEnviada ? detectarDescasamentos(escala, cargasRomaneioList.filter(c => !ehCargaPao(c.carga))) : []),
    ...(entrada.paoEnviado ? detectarDescasamentos(resultadoPao.escala, cargasRomaneioList.filter(c => ehCargaPao(c.carga))) : []),
    ...detectarMotoristaMultiplasPlacas(escalaCompleta),
    ...detectarCargaMultiRegiao(romaneioGeo),
    ...detectarRomaneioSemNf(romaneioGeo),
  ].sort((a, b) => a.carga.localeCompare(b.carga) || a.placa.localeCompare(b.placa))
  if (travaSemSinal.aviso) {
    avisos.push({ carga: '—', placa: '—', motivo: 'consulta_posicoes_suspeita', semSinal: travaSemSinal.semSinal, totalPlacas: travaSemSinal.totalPlacas })
  }
  // F2-09: aviso interno -- coletor fora (dia) e rastreador com falha (placa).
  for (const c of avaliacaoRastreadores.coletorFora) avisos.push({ carga: '—', placa: '—', motivo: 'coletor_fora', intervalo: `${c.inicio}–${c.fim}` })
  for (const [placa, fracao] of [...avaliacaoRastreadores.falhas].sort((a, b) => a[0].localeCompare(b[0]))) {
    avisos.push({ carga: '—', placa, motivo: 'rastreador_com_falha', fracaoAtrasada: fracao })
  }
  const falhasPonte = consumirFalhasPonte()
  if (falhasPonte > 0) avisos.push({ carga: '—', placa: '—', motivo: 'ponte_falhou', placasSemPonte: falhasPonte })
  if (geocodeParciais > 0) {
    avisos.push({ carga: '—', placa: '—', motivo: 'geocode_parcial', enderecosParciais: geocodeParciais })
  }

  // Task 4 (plano 24/09): camada de resolucao manual por NF -- aditiva, nunca
  // pode quebrar a geracao. `kpi_nf_resolucao` so' existe a partir do deploy
  // desta task; ate' la', buscarResolucoes lanca (tabela inexistente) e a
  // geracao segue normalmente sem nenhuma resolucao aplicada (mesmo relatorio
  // de hoje, so' logando o motivo).
  let historicoResolucoes: Awaited<ReturnType<typeof buscarResolucoes>> = []
  try {
    historicoResolucoes = await buscarResolucoes(EMPRESA_NUTRIMAX, data)
  } catch (err) {
    console.error('resolucoes manuais indisponiveis (tabela kpi_nf_resolucao ainda nao existe? ok antes do deploy da Task 4):', err)
    fontesIndisponiveis.push('resolucoes')
  }
  if (repetidas.cargas.length > 0) avisos.push({ carga: '—', placa: '—', motivo: 'cargas_repetidas', cargasRepetidas: repetidas.cargas, linhasRepetidas: repetidas.nfs })
  for (const fonte of fontesIndisponiveis) avisos.push({ carga: '—', placa: '—', motivo: 'fonte_indisponivel', fonte })
  // D-03/D-04 (plano mestre 23/10): placa fora da frota (contada como correta,
  // com a provavel do F1-04), provisoria declarada e ficticia (fora da conta).
  const detalheComResolucao = marcarSituacaoPlaca(aplicarResolucoes(detalhe, historicoResolucoes), {
    provisorias: placasProvisorias,
    // F2-REV-03: placa real declarada sem rastreador fica com o rotulo declarado.
    declaradasSemRastreador: placasSemRastreador,
    temCv: p => cvPorPlaca.has(p),
    sugestoes: retornoDetalhe?.sugestoesTroca,
  })

  // Bug real 25/09 (ver comentário completo de `contarConfirmadasPorCarga`
  // em agregacao.ts): `agregarPorCarga` (linhasKpi acima) so' enxerga
  // confirmadoUnitrac/confirmadoGps -- nao rodizio de carga inteira, R2,
  // parada curta/proxima etc, que `montarDetalheEntregas` (detalhe) decide
  // depois. `paradasReais`/"NF CONFIRMADAS" do resumo tem que contar
  // EXATAMENTE as mesmas NFs que saem 'ENTREGUE' nas abas por placa --
  // sobrescreve com a contagem real (nunca uma segunda regra de
  // confirmação, so' substitui a simplificada por essa).
  const confirmadasPorChave = contarConfirmadasPorCarga(detalheComResolucao)
  const linhasKpiConsistentes: LinhaKpiRomaneio[] = linhasKpi.map(l => {
    const paradasReais = confirmadasPorChave.get(`${l.carga}::${l.placa}`) ?? 0
    return {
      ...l,
      paradasReais,
      status: l.nfPlanejado != null && paradasReais < l.nfPlanejado ? 'INCOMPLETO' : 'OK',
    }
  })

  // Aviso de troca de placa (04/10): so' informa qual placa fez a carga.
  const trocasProvaveis = detectarTrocasProvaveis(cargasPorChave, cargasEscalaDivergenteInteira(detalheComResolucao), paradasPorPlaca)

  marcar('agregacao')
  // KPI-04: muita NF fora da conta, ou carga inteira fora sem troca informada.
  avisos.push(...avisosForaDaConta(detalheComResolucao))
  const xlsxBuf = await gerarKpiRomaneioXlsx(linhasKpiConsistentes, data, avisos, detalheComResolucao, undefined, undefined, {
    trocasProvaveis,
    // Linha de resumo (taxa automatica/apos conferencia) so' na Nutry Max --
    // ver `opcoes.resumoConfirmacao` em gerador-xlsx.ts.
    resumoConfirmacao: true,
  })
  marcar('xlsx')
  console.log(`[kpi tempo] ${data} total ${Math.round(tempos.reduce((a, [, ms]) => a + ms, 0) / 1000)}s | ` + tempos.map(([e, ms]) => `${e} ${(ms / 1000).toFixed(1)}s`).join(' | '))

  return {
    xlsx: xlsxBuf,
    detalhe: detalheComResolucao,
    linhasKpi: linhasKpiConsistentes,
    avisos,
    qtdCargasNutry: linhasKpi.filter(l => !l.carga.startsWith(PAO_PREFIXO)).length,
    ...(territorioIndisponivel ? { territorioIndisponivel: true } : {}),
  }
}
