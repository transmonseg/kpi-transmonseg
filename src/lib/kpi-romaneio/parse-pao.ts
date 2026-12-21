import { copiaIsolada } from '@/lib/pdf-copia-isolada'
import type { LinhaRomaneio, LinhaEscala } from './types'
import { normPlaca } from '@/lib/unitrac-api'
import { PAO_PREFIXO } from './constants'

// Formato "PROGRAMAÇÃO JAC (CONGELADO)" (romaneio do pão, pedido da Erica
// 15/09 no grupo KPI AJUSTES) -- extraido via pdf-parse (mesma lib que
// parse-romaneio.ts, sem opcao de layout), o que cola varias colunas sem
// separador confiavel. Ver spec 2026-09-15-motor-confirmacao-romaneio-pao-design.md,
// secao "Risco tecnico", pras amostras reais que motivaram cada regex.
const DATA_RE = /^DATA(\d{2})\/(\d{2})\/(\d{4})$/
const ROMANEIO_RE = /^ROMANEIO(\d+)MOTORISTAAJUDANTE$/
const CARRO_RE = /^CARRO(\d+)([A-Z].*)$/
// Fix (revisao final de branch 15/09, Important 5): quando a coluna CARRO
// vem com a placa EM BRANCO no documento, o pdf-parse emite so' "CARRO36"
// (nada pra colar depois do numero) -- CARRO_RE nao casa e, sem esta
// segunda regex, a linha do CARRO seria consumida como se fosse a linha de
// motorista, perdendo o motorista de verdade que vem logo abaixo.
// Task 2 (plano 2026-09-30, item 3 -- PAO-11 29/09): placa "-" no documento
// sai "CARRO0-" no pdf-parse; sem o "-?" a linha virava motorista "CARRO0".
const CARRO_SEM_PLACA_RE = /^CARRO(\d*)-?$/
// Placa escrita errada na escala do pao, sempre igual (grupo KPI AJUSTES
// 06/11): "RQO-5E38" nao existe na frota, o carro e' a TOS-5E38 -- a
// operacao registrava a troca a mao todo dia (8 de 12 dias desde 15/10).
const PLACA_ERRADA_NO_PAO: Record<string, string> = { RQO5E38: 'TOS-5E38' }
// Cabecalho de coluna do bloco de entregas -- marca o fim da area de
// identificacao (CARRO/motorista). Nunca pode ser lido como motorista.
const ORDEM_HEADER_RE = /^ORDEM/
// NF sempre 6 digitos nas duas amostras reais (14 e 15/09) -- lookahead
// negativo evita casar com a linha de totais do fim de cada ROMANEIO
// (numeros de QTD/PESO/VALOR colados, ex. "3002162,92073 R$..." tem uma
// sequencia de 7+ digitos antes da virgula, nunca exatamente 6 seguidos
// de letra).
const NF_LINHA_RE = /^(\d{6})(?!\d)(.*)$/

// Bairros que sabidamente ficam fora do municipio do Rio de Janeiro --
// lista ampliada com o PDF real de 24/09 (verificacao manual, ver
// analise-pao-24-09.md). Ampliar sob demanda quando aparecer bairro de
// outro municipio que ainda nao esteja aqui (ver spec, "Fora do escopo").
const BAIRROS_NITEROI = new Set([
  'BADU', 'PENDOTIBA', 'PIRATININGA', 'ITAIPU',
  'ICARAI', 'INGA', 'SANTA ROSA', 'SAO FRANCISCO', 'CAMBOINHAS',
])
const BAIRROS_SAO_GONCALO = new Set(['NOVA CIDADE', 'MUTONDO'])
const BAIRROS_ITABORAI = new Set(['OUTEIRO DAS PEDRAS'])
// Inoa e Itaipuacu (bairro "BARROCO" dentro do distrito de Itaipuacu) sao
// de Marica. O pdf-parse as vezes traz o nome do distrito entre parenteses
// colado ao bairro ("INOA (INOA)", "BARROCO (ITAIPUACU)") -- normalizarBairro
// separa essa parte pra podermos casar tanto pelo nome do bairro quanto
// pelo do distrito.
const BAIRROS_MARICA = new Set(['INOA', 'ITAIPUACU', 'BARROCO'])

// Fix round 1 (pos-revisao Task 1): o PDF as vezes traz o bairro acentuado
// ("ICARAÍ", "INGÁ", "INOÃ", "SÃO FRANCISCO", "SÃO GONÇALO") -- so' as
// chaves dos Sets acima (sem acento) casavam antes, entao "ICARAÍ" caia no
// bairro desconhecido (RIO DE JANEIRO) igual ao bug original. Remove
// diacriticos via NFD antes de comparar, alem de caixa alta e espacos
// colapsados; o `bairro` original (acentuado ou nao) continua indo pro
// endereco geocodificavel sem alteracao.
function semAcento(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '')
}

function normalizarBairro(bairro: string): { base: string; parenteses: string } {
  const norm = semAcento(bairro.toUpperCase().trim()).replace(/\s+/g, ' ')
  const m = norm.match(/^(.*?)\s*\(([^)]*)\)\s*$/)
  if (m) return { base: m[1].trim(), parenteses: m[2].trim() }
  return { base: norm, parenteses: '' }
}

// "CENTRO" sozinho e' ambiguo (existe em varios municipios) -- so' conta
// como Marica quando o proprio nome do cliente entrega o municipio (ex.
// "PREZUNIC MARICA" no bairro "CENTRO", visto no PDF real de 24/09).
//
// Achado 05/10 (KPI ao vivo): cargas do pao do interior (Macae, Rio das
// Ostras, Campos, Bom Jesus, Volta Redonda) saiam "RIO DE JANEIRO" e
// geocodificavam no Rio. Pista no nome do cliente vem primeiro; bairro
// inequivoco depois. `explicito` diz se a cidade veio de evidencia (pista ou
// bairro conhecido) ou do padrao -- so' os do padrao herdam a cidade da carga.
const PISTAS_CLIENTE: [RegExp, string][] = [
  [/\bBUZIOS\b/, 'ARMACAO DOS BUZIOS'],
  [/\bARARUAMA\b/, 'ARARUAMA'],
  [/\bBOM JESUS\b/, 'BOM JESUS DO ITABAPOANA'],
  [/\bMARICA\b/, 'MARICA'],
  [/\bCABO FRIO\b/, 'CABO FRIO'],
  [/\bNITEROI\b/, 'NITEROI'],
  [/\bSAO GONCALO\b/, 'SAO GONCALO'],
  [/\bMACAE\b/, 'MACAE'],
  [/\bRIO DAS OSTRAS\b/, 'RIO DAS OSTRAS'],
  [/\bCAMPOS\b/, 'CAMPOS DOS GOYTACAZES'],
  [/\bITABORAI\b/, 'ITABORAI'],
  [/\bRIO BONITO\b/, 'RIO BONITO'],
  [/\bSAQUAREMA\b/, 'SAQUAREMA'],
  [/\bVOLTA REDONDA\b/, 'VOLTA REDONDA'],
  [/\bBARRA MANSA\b/, 'BARRA MANSA'],
  [/\bPETROPOLIS\b/, 'PETROPOLIS'],
  [/\bTERESOPOLIS\b/, 'TERESOPOLIS'],
  [/\bNOVA FRIBURGO\b/, 'NOVA FRIBURGO'],
  [/\bSERRA AZUL CORDEIRO\b/, 'CORDEIRO'], // 219487 02/12, bairro SAO LUIZ (de Cordeiro)
]
// Bairros que so' existem fora do Rio (nada de MANGUINHOS, VALE ENCANTADO,
// AROEIRA: tambem existem no Rio).
const BAIRROS_INTERIOR: Record<string, string> = {
  ATERRADO: 'VOLTA REDONDA',
  CAVALEIROS: 'MACAE', 'PRAIA DOS CAVALEIROS': 'MACAE', 'NOVO CAVALEIROS': 'MACAE',
  'EXTENSAO DO BOSQUE': 'RIO DAS OSTRAS',
  BRAGA: 'CABO FRIO',
  // 02/12 (PAO-3, Serra Azul): bairro so' de Nova Friburgo -- puxa a carga
  // (Sao Geraldo, Centro) pra Friburgo; antes caia tudo no Rio e nao geocodificava.
  'PARQUE MARIA TERESA': 'NOVA FRIBURGO', 'PARQUE MARIA TEREZA': 'NOVA FRIBURGO', 'CONSELHEIRO PAULINO': 'NOVA FRIBURGO',
  MURY: 'NOVA FRIBURGO', // PAO-4 02/12 (puxa OLARIA da mesma carga, que tambem existe no Rio)
  PIABETA: 'MAGE', // 219491 Boa Dica, carga de Teresopolis -- Piabeta e' Mage
}
const CIDADE_PADRAO = 'RIO DE JANEIRO'
// Bairros do município do Rio com nome que nao se repete nas cidades do pão
// (fora CENTRO, SANTA CRUZ etc.). Bairro aqui vence a pista no nome do
// cliente -- achado 06/10, PAO-4: "HORTIFRUTI SIQUEIRA CAMPOS" (rua de
// Copacabana) puxava a carga inteira de Ipanema pra Campos dos Goytacazes.
const BAIRROS_RIO = new Set([
  'COPACABANA', 'IPANEMA', 'LEBLON', 'LEME', 'GAVEA', 'LAGOA', 'JARDIM BOTANICO', 'HUMAITA', 'BOTAFOGO', 'URCA',
  'FLAMENGO', 'LARANJEIRAS', 'CATETE', 'GLORIA', 'COSME VELHO', 'SANTA TERESA', 'LAPA', 'SAUDE', 'GAMBOA',
  'SANTO CRISTO', 'CIDADE NOVA', 'ESTACIO', 'CATUMBI', 'RIO COMPRIDO', 'TIJUCA', 'GRAJAU', 'VILA ISABEL',
  'ANDARAI', 'MARACANA', 'PRACA DA BANDEIRA', 'ALTO DA BOA VISTA', 'SAO CONRADO', 'VIDIGAL', 'ROCINHA',
  'BARRA DA TIJUCA', 'RECREIO DOS BANDEIRANTES', 'JACAREPAGUA', 'FREGUESIA (JACAREPAGUA)', 'TAQUARA', 'PECHINCHA',
  'ANIL', 'CURICICA', 'TANQUE', 'PRACA SECA', 'VILA VALQUEIRE', 'VARGEM GRANDE', 'VARGEM PEQUENA',
  'CAMORIM', 'ITANHANGA', 'JOA', 'GARDENIA AZUL', 'CIDADE DE DEUS', 'GRUMARI', 'MEIER', 'ENGENHO NOVO',
  'MANGUEIRA', 'SAO CRISTOVAO', 'BENFICA', 'CAJU', 'MARE', 'BONSUCESSO', 'RAMOS', 'OLARIA', 'PENHA',
  'PENHA CIRCULAR', 'BRAS DE PINA', 'CORDOVIL', 'PARADA DE LUCAS', 'VIGARIO GERAL', 'IRAJA', 'VISTA ALEGRE',
  'VILA DA PENHA', 'VILA KOSMOS', 'VICENTE DE CARVALHO', 'MADUREIRA', 'CASCADURA', 'CAMPINHO', 'QUINTINO BOCAIUVA',
  'CAVALCANTI', 'ENGENHEIRO LEAL', 'OSWALDO CRUZ', 'BENTO RIBEIRO', 'MARECHAL HERMES', 'ROCHA MIRANDA',
  'HONORIO GURGEL', 'COLEGIO', 'PAVUNA', 'ANCHIETA', 'GUADALUPE', 'RICARDO DE ALBUQUERQUE', 'DEODORO',
  'REALENGO', 'PADRE MIGUEL', 'BANGU', 'SENADOR CAMARA', 'CAMPO GRANDE', 'SANTISSIMO', 'SENADOR VASCONCELOS',
  'COSMOS', 'INHOAIBA', 'PACIENCIA', 'SEPETIBA', 'GUARATIBA', 'BARRA DE GUARATIBA', 'PEDRA DE GUARATIBA',
  'ILHA DO GOVERNADOR', 'GALEAO', 'JARDIM GUANABARA', 'PORTUGUESA', 'TAUA', 'CACUIA', 'PITANGUEIRAS',
  'ABOLICAO', 'PIEDADE', 'ENCANTADO', 'AGUA SANTA', 'LINS DE VASCONCELOS', 'TODOS OS SANTOS', 'CACHAMBI',
  'ENGENHO DE DENTRO', 'MARIA DA GRACA', 'DEL CASTILHO', 'INHAUMA', 'HIGIENOPOLIS', 'TOMAS COELHO',
  'PILARES', 'ENGENHO DA RAINHA', 'MANGUINHOS', 'JACARE', 'JACAREZINHO', 'RIACHUELO', 'SAMPAIO', 'ROCHA',
  'SAO FRANCISCO XAVIER', 'TURIANO', 'MAGALHAES BASTOS', 'VILA MILITAR', 'JARDIM SULACAP', 'GERICINO',
  'COELHO NETO', 'ACARI', 'BARROS FILHO', 'COSTA BARROS', 'PARQUE COLUMBIA', 'JARDIM AMERICA', 'VAZ LOBO',
  'TURIACU', 'ZUMBI', 'FREGUESIA (ILHA)', 'MONERO', 'BANCARIOS', 'COCOTA', 'PRAIA DA BANDEIRA', 'TUBIACANGA',
])

function municipioPorBairro(bairro: string, clienteNome: string): { cidade: string; explicito: boolean } {
  const { base, parenteses } = normalizarBairro(bairro)
  const cliente = semAcento(clienteNome.toUpperCase())
  if (BAIRROS_NITEROI.has(base)) return { cidade: 'NITEROI', explicito: true }
  if (BAIRROS_SAO_GONCALO.has(base)) return { cidade: 'SAO GONCALO', explicito: true }
  if (BAIRROS_ITABORAI.has(base)) return { cidade: 'ITABORAI', explicito: true }
  if (BAIRROS_MARICA.has(base) || BAIRROS_MARICA.has(parenteses)) return { cidade: 'MARICA', explicito: true }
  if (!BAIRROS_RIO.has(base)) for (const [re, cidade] of PISTAS_CLIENTE) if (re.test(cliente)) return { cidade, explicito: true }
  if (BAIRROS_INTERIOR[base]) return { cidade: BAIRROS_INTERIOR[base], explicito: true }
  return { cidade: CIDADE_PADRAO, explicito: false }
}

/** "AVENIDA COMENDADOR TELES 1131" -> "AVENIDA COMENDADOR TELES, 1131".
 *  02/12 (grupo, RQO1B27/219496 MULTIMARKET): sem a virgula o geocode nao
 *  separa rua e numero e o endereco fica "nao localizado" (com ela, CNEFE
 *  acha). So' quando nao ha virgula nenhuma, o numero e' o ultimo pedaco e o
 *  que vem antes nao e' rodovia/km ("ROD BR 116" fica como esta'). */
export function virgulaAntesDoNumero(rua: string): string {
  if (rua.includes(',')) return rua
  // "DR BENEDITO B COSTA NÚMERO S/N COMPLEMENTO LOTE 1 SLJ" (PAO-3 02/12)
  const rotulado = rua.match(/^(.*?)\s+N[ÚU]MERO\s+(\S+)(?:\s+COMPLEMENTO\b.*)?$/i)
  if (rotulado) return `${rotulado[1]}, ${rotulado[2]}`
  const m = rua.match(/^(.*[A-ZÀ-Ÿ]{2,}.*?)\s+(\d{1,6}[A-Z]?)\s*$/)
  if (!m) return rua
  if (/\b(BR|RJ|KM|ROD|RODOVIA|N|NO|NUMERO|NÚMERO)\.?$/.test(m[1].toUpperCase())) return rua
  return `${m[1]}, ${m[2]}`
}

/** Cliente sem pista de cidade herda a cidade da carga quando as entregas
 *  com cidade explicita da mesma carga apontam pra uma so' (fora do Rio). */
function herdarCidadeDaCarga(linhas: LinhaRomaneio[], explicitos: boolean[]): void {
  const cidadeDe = (l: LinhaRomaneio) => l.endereco.replace(/^.* - [^,]*, (.*) - \*$/, '$1')
  const porCarga = new Map<string, number[]>()
  linhas.forEach((l, i) => porCarga.set(l.carga, [...(porCarga.get(l.carga) ?? []), i]))
  for (const idx of porCarga.values()) {
    const cidades = new Set(idx.filter(i => explicitos[i]).map(i => cidadeDe(linhas[i])))
    if (cidades.size !== 1) continue
    const [cidade] = cidades
    if (cidade === CIDADE_PADRAO) continue
    for (const i of idx) {
      if (explicitos[i]) continue
      const l = linhas[i]
      l.endereco = l.endereco.replace(new RegExp(`, ${CIDADE_PADRAO} - \\*$`), `, ${cidade} - *`)
    }
  }
}

// Prefixos de logradouro conhecidos nas amostras reais (RUA, AVENIDA/AVN/AV,
// ESTRADA/EST, TRAVESSA, ALAMEDA, LARGO, PRACA/PRAÇA, ROD/RODOVIA) --
// usados so' como ultimo recurso, quando a coluna de endereco veio colada
// direto no nome do cliente sem nenhum separador de 2+ espacos (ver
// `dividirClienteEndereco`).
const PREFIXO_LOGRADOURO_RE = /(RUA|AVENIDA|AVN|ESTRADA|TRAVESSA|ALAMEDA|LARGO|PRA[CÇ]A|ROD(?:OVIA)?)(?=[ ,.]|$)/
const PREFIXO_ABREVIADO_RE = /(?<=\S)(ETR|EST|PCA|AV|R)[.:]? (?=[A-ZÀ-Ÿ].*\d)/

// O layout normal do PDF (via pdf-parse, sem opcao de layout) cola 4
// colunas por linha de entrega -- CLIENTE, ENDERECO, BAIRRO, numeros de
// QTD/PESO/VALOR -- separadas por 2+ espacos. Duas quebras reais vistas no
// PDF de 24/09 (ver analise-pao-24-09.md) bagunçam a contagem de colunas:
//  (a) o nome do cliente tem um espaco duplo por acidente no proprio
//      documento ("PREZUNIC MEIER  LJ 729", "SUPERPRIX TIJUCA  USINA") --
//      o split gera uma coluna extra ANTES do endereco;
//  (b) o endereco vem colado no nome do cliente sem separador nenhum
//      ("...PANIFICACAO RUA LOPES TROVAO,109", "...CPRJRUA SENADOR
//      ALENCAR, 33") -- o split nao separa cliente de endereco.
// Em ambos os casos o BAIRRO (penultima coluna) e os NUMEROS (ultima) ja'
// saem certos do split; so' precisamos reconstruir cliente/endereco a
// partir do que sobrou.
export function dividirClienteEndereco(restante: string[]): { clienteNome: string; enderecoRua: string } {
  if (restante.length === 0) return { clienteNome: '', enderecoRua: '' }
  if (restante.length >= 2) {
    // Caso (a): a ultima coluna que sobrou e' o endereco de verdade; tudo
    // antes (nome do cliente, mesmo que o split tenha partido em pedacos
    // por causa do espaco duplo acidental) volta a virar um so' nome.
    return {
      clienteNome: restante.slice(0, -1).join(' '),
      enderecoRua: restante[restante.length - 1],
    }
  }
  // Caso (b): so' sobrou um pedaco (cliente+endereco colados). Acha o
  // prefixo de logradouro conhecido e corta ali.
  const glued = restante[0]
  const m = glued.match(PREFIXO_LOGRADOURO_RE)
  if (m && m.index !== undefined && m.index > 0) {
    return { clienteNome: glued.slice(0, m.index).trim(), enderecoRua: glued.slice(m.index).trim() }
  }
  // 01/12: logradouro abreviado (R, AV, EST, ETR, PCA) colado no nome
  // ("MENDANHAEST DO MENDANHA,4517"). Abreviacao curta aparece dentro de
  // nome comum, entao so' corta quando ela vem grudada no fim do nome (sem
  // espaco antes) e o resto tem numero -- "BAR DO ZE" segue inteiro.
  const a = glued.match(PREFIXO_ABREVIADO_RE)
  if (a && a.index !== undefined && a.index > 0) {
    return { clienteNome: glued.slice(0, a.index).trim(), enderecoRua: glued.slice(a.index).trim() }
  }
  return { clienteNome: glued, enderecoRua: '' }
}

// Quebra real do PDF de 01/10 (NF 216382, "...CAMBAUBA      RUA CAMBAUBA,
// 404JARDIM GUANABARA325,925,9141,62R$"): o split por 2+ espacos so' acha
// 2 colunas porque ENDERECO, BAIRRO e numeros vieram colados sem espaco.
// Recupera as 3 colunas so' quando os dois cortes sao inequivocos:
//  - numeros: sufixo que comeca em digito e termina em "R$", colado logo
//    depois de uma letra/")" (fim do nome do bairro);
//  - endereco|bairro: o ULTIMO digito (numero do endereco) seguido de um
//    trecho so' de letras/espacos/parenteses (o bairro).
// Endereco sem numero (S/N) nao tem ancora pro corte -- devolve null e a
// linha segue descartada com aviso, como antes (nunca chuta onde cortar).
function separarEnderecoBairroNumeros(colado: string): { enderecoRua: string; bairro: string; numeros: string } | null {
  const n = colado.match(/^(.*[A-Za-zÀ-ÿ)])(\d[\d.,]*\s*R\$)$/)
  if (!n) return null
  const eb = n[1].match(/^(.*\d)\s*([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ ()]*)$/)
  if (!eb) return null
  return { enderecoRua: eb[1].trim(), bairro: eb[2].trim(), numeros: n[2] }
}

// A linha de motorista+ajudante nunca tem separador confiavel quando os
// dois vem preenchidos ("Ednilson RicaldoniLucas Rafael") -- so' "-"
// isolado (vazio) tem delimitador claro. Ajudante e' informacao de apoio
// no relatorio, nunca entra em nenhuma confirmacao de entrega -- a
// heuristica de transicao minuscula->maiuscula e' melhor esforco
// deliberado (spec, "Fora do escopo"), nao uma garantia.
function splitMotoristaAjudante(linha: string): { motorista: string; ajudante: string } {
  if (linha === '--') return { motorista: '', ajudante: '' }
  if (linha.startsWith('-')) return { motorista: '', ajudante: linha.slice(1).trim() }
  if (linha.endsWith('-')) return { motorista: linha.slice(0, -1).trim(), ajudante: '' }
  const m = linha.match(/^(.+?[a-zà-ÿ])([A-ZÀ-Ÿ].*)$/)
  if (m) return { motorista: m[1].trim(), ajudante: m[2].trim() }
  return { motorista: linha.trim(), ajudante: '' }
}

type ContextoPao = {
  carga: string
  placaRaw: string
  placaNorm: string
  motorista: string
  ajudante: string
  motoristaLido: boolean
  /** F1-04 (KN-03 b): numero do carro no JAC ("CARRO36"); a placa do mesmo
   *  carro muda de um dia pro outro, o numero e' a pista pro historico. */
  numeroCarro?: string
}

/** "36" -> "36"; "" ou "0" (placa "-", "CARRO0-") -> sem numero. */
const numeroDoCarro = (s: string | undefined) => (s && Number(s) > 0 ? String(Number(s)) : undefined)

export type ResultadoParsePao = { linhas: LinhaRomaneio[]; escala: LinhaEscala[] }

function fecharContexto(ctx: ContextoPao | null, destino: string | null, escala: LinhaEscala[]): void {
  if (!ctx || !destino) return
  escala.push({
    carga: ctx.carga,
    placaRaw: ctx.placaRaw,
    placaNorm: ctx.placaNorm,
    destino,
    motorista: ctx.motorista,
    ajudante1: ctx.ajudante || null,
    ajudante2: null,
    pesoKg: null,
    entPlanejado: null,
    nfPlanejado: null,
  })
}

/** Pura -- recebe o texto ja' extraido (pdf-parse) e a data esperada
 *  (YYYY-MM-DD), devolve as entregas no MESMO formato do romaneio Nutry Max
 *  (LinhaRomaneio) mais uma LinhaEscala sintetica por ROMANEIO (evita falso
 *  aviso de "sem escala" -- ver spec, secao 3). Lanca erro claro se a data
 *  do cabecalho do PDF nao bater com `data`, ou se nao achar cabecalho
 *  nenhum de DATA (PDF errado). */
export function parsePaoTexto(texto: string, data: string): ResultadoParsePao {
  const linhas: LinhaRomaneio[] = []
  const cidadeExplicita: boolean[] = []
  const escala: LinhaEscala[] = []
  let ctx: ContextoPao | null = null
  let destinoPrimeiraEntrega: string | null = null
  let dataConfirmada = false

  for (const raw of texto.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue

    const d = line.match(DATA_RE)
    if (d) {
      const dataArquivo = `${d[3]}-${d[2]}-${d[1]}`
      if (dataArquivo !== data) {
        throw new Error(`Romaneio do Pão é do dia ${dataArquivo}, mas o relatório pedido é de ${data}. Confira se subiu o arquivo certo.`)
      }
      dataConfirmada = true
      continue
    }

    const r = line.match(ROMANEIO_RE)
    if (r) {
      fecharContexto(ctx, destinoPrimeiraEntrega, escala)
      ctx = { carga: `${PAO_PREFIXO}${r[1]}`, placaRaw: '', placaNorm: '', motorista: '', ajudante: '', motoristaLido: false }
      destinoPrimeiraEntrega = null
      continue
    }
    if (!ctx) continue

    const c = line.match(CARRO_RE)
    if (c) {
      ctx.numeroCarro = numeroDoCarro(c[1])
      const resto = c[2].trim()
      // Fix (revisao final 15/09, Important 5): com a placa em branco o
      // pdf-parse pode colar a linha de motorista logo depois do numero do
      // carro ("CARRO36Luis Paulo-"). Placa real NUNCA tem minuscula --
      // discriminador seguro pra nao gravar um nome de pessoa como placa.
      if (/[a-zà-ÿ]/.test(resto)) {
        const ma = splitMotoristaAjudante(resto)
        ctx.motorista = ma.motorista
        ctx.ajudante = ma.ajudante
        ctx.motoristaLido = true
        console.warn(`[parse-pao] ${ctx.carga}: CARRO sem placa no documento -- motorista lido da propria linha do CARRO: ${JSON.stringify(resto)}`)
        continue
      }
      const certa = PLACA_ERRADA_NO_PAO[normPlaca(resto)]
      ctx.placaRaw = certa ?? resto
      ctx.placaNorm = normPlaca(ctx.placaRaw)
      continue
    }
    const semPlaca = line.match(CARRO_SEM_PLACA_RE)
    if (semPlaca) {
      ctx.numeroCarro = numeroDoCarro(semPlaca[1])
      // Placa em branco no documento: segue com placaRaw '' (a carga sai
      // como "SEM PLACA" no relatorio, ver gerador-xlsx.ts), mas o bloco
      // continua valido -- o motorista da linha seguinte NAO se perde mais.
      console.warn(`[parse-pao] ${ctx.carga}: bloco CARRO sem placa preenchida (${JSON.stringify(line)}) -- carga sai sem placa`)
      continue
    }
    if (ORDEM_HEADER_RE.test(line)) {
      ctx.motoristaLido = true
      continue
    }

    // Fix (revisao final 15/09, Important 5): a leitura do motorista era
    // condicionada a `ctx.placaRaw` -- bloco com placa em branco perdia
    // TAMBEM o motorista, mesmo estando no PDF. Agora so' o flag de posicao
    // (`motoristaLido`, junto com a guarda de ORDEM acima) decide.
    if (!ctx.motoristaLido) {
      const ma = splitMotoristaAjudante(line)
      ctx.motorista = ma.motorista
      ctx.ajudante = ma.ajudante
      ctx.motoristaLido = true
      continue
    }

    const nf = line.match(NF_LINHA_RE)
    if (!nf) {
      // Fix (revisao final 15/09, Important 4): descarte silencioso. ORDEM
      // isolado, cabecalho de coluna e linha de total caem aqui legitimamente
      // (nao geram ruido), mas uma linha que PARECE entrega -- comeca com
      // numero de documento, tem colunas separadas por 2+ espacos e texto --
      // e' descarte suspeito e precisa deixar rastro pra diagnostico manual.
      if (/^\d{4,}/.test(line) && /\s{2,}/.test(line) && /[A-Za-zÀ-ÿ]/.test(line)) {
        console.warn(`[parse-pao] ${ctx.carga}: linha de entrega descartada -- NF fora do padrao de 6 digitos: ${JSON.stringify(line)}`)
      }
      continue
    }

    const partes = nf[2].split(/\s{2,}/).map(s => s.trim()).filter(Boolean)
    if (partes.length === 2 && /^[A-Za-zÀ-ÿ]/.test(partes[0])) {
      const sep = separarEnderecoBairroNumeros(partes[1])
      if (sep) partes.splice(1, 1, sep.enderecoRua, sep.bairro, sep.numeros)
    }
    // Menos de 3 pedacos, ou primeiro pedaco sem nenhuma letra: e' a linha
    // de total (numeros colados), nao uma entrega de verdade -- ignora.
    if (partes.length < 3 || !/[A-Za-zÀ-ÿ]/.test(partes[0])) {
      // Fix (revisao final 15/09, Important 4): linha de total comeca por
      // numero/pontuacao (",99317.799,61R$"); nome de cliente sempre comeca
      // por letra -- so' esta segunda forma e' descarte suspeito.
      if (partes.length > 0 && /^[A-Za-zÀ-ÿ]/.test(partes[0])) {
        console.warn(`[parse-pao] ${ctx.carga}: linha de entrega descartada -- formato inesperado (${partes.length} coluna(s)): ${JSON.stringify(line)}`)
      }
      continue
    }

    // Colunas de verdade sao sempre as duas ultimas (BAIRRO, numeros) --
    // o que sobra antes pode estar bem formado (cliente, endereco) ou
    // bagunçado por uma das duas quebras reais do documento (ver
    // `dividirClienteEndereco`).
    const bairro = partes[partes.length - 2]
    const { clienteNome, enderecoRua } = dividirClienteEndereco(partes.slice(0, -2))
    const { cidade: municipio, explicito } = municipioPorBairro(bairro, clienteNome)
    cidadeExplicita.push(explicito)
    if (destinoPrimeiraEntrega === null) destinoPrimeiraEntrega = bairro

    linhas.push({
      carga: ctx.carga,
      destino: destinoPrimeiraEntrega,
      placa: ctx.placaRaw,
      motorista: ctx.motorista,
      ajudantes: ctx.ajudante ? [ctx.ajudante] : [],
      nf: nf[1],
      clienteCodigo: nf[1],
      clienteNome,
      // Formato compativel com a cascata de geocode/guarda territorial ja'
      // existente (mesmo formato de kpi_romaneio_geocode_cache): "RUA/NUM
      // - BAIRRO, CIDADE - COMPLEMENTO". `enderecoRua` ja' vem com rua e
      // numero juntos do proprio documento (as vezes colados de forma
      // estranha, ver spec "Risco tecnico") -- passa adiante como veio,
      // nunca tenta adivinhar onde cortar um numero ambiguo.
      endereco: `${virgulaAntesDoNumero(enderecoRua)} - ${bairro}, ${municipio} - *`,
      ...(ctx.numeroCarro ? { numeroCarro: ctx.numeroCarro } : {}),
    })
  }
  fecharContexto(ctx, destinoPrimeiraEntrega, escala)
  herdarCidadeDaCarga(linhas, cidadeExplicita)

  if (!dataConfirmada) {
    throw new Error('Romaneio do Pão sem cabeçalho de data (linha "DATA dd/mm/aaaa") -- confira se é o PDF certo.')
  }

  return { linhas, escala }
}

export async function parsePao(buffer: Buffer, data: string): Promise<ResultadoParsePao> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pdfParse = require('pdf-parse') as (buf: Buffer) => Promise<{ text: string }>
  const { text } = await pdfParse(copiaIsolada(buffer))
  return parsePaoTexto(text, data)
}
