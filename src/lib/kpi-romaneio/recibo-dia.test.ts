import { describe, it, expect } from 'vitest'
import { avisosDoRecibo } from './recibo-dia'
import type { LinhaEscala, LinhaRomaneio } from './types'
import fixture from './recibo-dia.fixture-2026-10-23.json'

// F3-06 (ING-16): em 23/10 as divergências entre escala e romaneio só
// apareciam dentro da planilha. Fixture real: escala 8081 (77 cargas, carga,
// placa, destino, NF planejado, DUPLICADO) e romaneio 8012 (76 cargas, notas
// por carga), lidos dos PDFs da auditoria.
const escala23 = fixture.escala.map(e => ({ ...e, placaRaw: e.placaNorm, motorista: '', ajudante1: null, ajudante2: null, pesoKg: null, entPlanejado: null })) as LinhaEscala[]
const romaneio23: LinhaRomaneio[] = fixture.cargasRomaneio.flatMap(c => Array.from({ length: c.nfsRomaneio }, (_, i) => ({
  carga: c.carga, destino: '', placa: c.placaNorm, motorista: '', ajudantes: [], nf: `${c.carga}-${i}`, clienteCodigo: '', clienteNome: '', endereco: '',
})))
const vazio = { linhas: [], escala: [] }

describe('avisosDoRecibo (F3-06)', () => {
  it('23/10: exatamente os 2 avisos da auditoria -- 100751 (LLD4202) sem romaneio e ZONA NORTE 3 com 21 na escala e 20 no romaneio', () => {
    const avisos = avisosDoRecibo({ romaneio: romaneio23, escala: escala23, pao: vazio, escalaEnviada: true, paoEnviado: false })
    expect(avisos.map(a => a.texto)).toEqual([
      'Carga 100751 (LLD4202, JOSE ROBERTO) está na escala e não veio no romaneio.',
      'Carga 100787 (RQU8D91, ZONA NORTE 3): 21 notas na escala e 20 no romaneio.',
    ])
  })

  it('sem escala enviada: nenhum aviso de descasamento (não marca tudo "sem escala")', () => {
    expect(avisosDoRecibo({ romaneio: romaneio23, escala: [], pao: vazio, escalaEnviada: false, paoEnviado: false })).toEqual([])
  })

  it('escala guardada com o nome antigo da coluna: "VEICULO" vira aviso de placa em 2 cargas', () => {
    const esc = [
      { ...escala23[0], statusRastreador: 'MOT, VEICULO', duplicado: undefined },
      { ...escala23[1], placaNorm: escala23[0].placaNorm },
    ] as LinhaEscala[]
    const rom = romaneio23.filter(l => l.carga === esc[0].carga || l.carga === esc[1].carga).map(l => ({ ...l, placa: escala23[0].placaNorm }))
    const avisos = avisosDoRecibo({ romaneio: rom, escala: esc, pao: vazio, escalaEnviada: true, paoEnviado: false })
    expect(avisos.filter(a => a.tipo === 'veiculo_duas_cargas').map(a => a.texto))
      .toEqual([`Placa ${escala23[0].placaNorm} em 2 cargas na escala (${[esc[0].carga, esc[1].carga].sort().join(' e ')}).`])
  })

  it('"MOT," (motorista em 2 cargas) não vira aviso de veículo', () => {
    const avisos = avisosDoRecibo({ romaneio: romaneio23, escala: escala23, pao: vazio, escalaEnviada: true, paoEnviado: false })
    expect(avisos.some(a => a.tipo === 'veiculo_duas_cargas')).toBe(false)
  })

  it('carga no romaneio sem escala e pão contra a própria escala sintética', () => {
    const rom = [...romaneio23, { ...romaneio23[0], carga: '199999', placa: 'ABC1D23', nf: 'X1' }]
    const avisos = avisosDoRecibo({
      romaneio: rom, escala: escala23, escalaEnviada: true, paoEnviado: true,
      pao: { linhas: [{ ...romaneio23[0], carga: 'PAO-36', placa: 'RBI1J86', nf: '217492' }], escala: [{ ...escala23[0], carga: 'PAO-36', placaNorm: 'RBI1J86', nfPlanejado: 1 }] },
    })
    expect(avisos.map(a => a.texto)).toContain('Carga 199999 (ABC1D23) está no romaneio e não está na escala.')
    expect(avisos.some(a => a.texto.includes('PAO-36'))).toBe(false)
  })

  it('03/11: romaneio com NF vazia vira aviso na hora do envio', () => {
    const rom: LinhaRomaneio[] = ['2081', '2898'].map(c => ({
      carga: '101465', destino: 'BAIXADA', placa: 'RBI1E10', motorista: '', ajudantes: [], nf: `SEMNF-101465-${c}`, clienteCodigo: c, clienteNome: '', endereco: '',
    }))
    const avisos = avisosDoRecibo({ romaneio: rom, escala: [], pao: vazio, escalaEnviada: false, paoEnviado: false })
    expect(avisos).toEqual([{ tipo: 'romaneio_sem_nf', texto: 'Carga 101465 (RBI1E10): o romaneio veio sem o número da NF em 2 clientes. Entraram no KPI pelo código do cliente (NF "SEMNF-…").' }])
  })
})

describe('cargas de dia anterior no recibo (16/12)', () => {
  // 16/12: o romaneio veio com 22 cargas de 15/12 (648 NFs, ja entregues).
  // O calculo ja as tirava da conta, mas o recibo listava as 22 como "esta no
  // romaneio e nao esta na escala" -- a operacao achou que era erro de leitura.
  it('carga repetida sai da lista "nao esta na escala" e vira 1 linha so', () => {
    const extra: LinhaRomaneio[] = ['104873', '104874'].flatMap(carga => [0, 1].map(i => ({
      carga, destino: '', placa: 'RQV6I51', motorista: '', ajudantes: [], nf: `${carga}-${i}`, clienteCodigo: '', clienteNome: '', endereco: '',
    })))
    const dia = { romaneio: [...romaneio23, ...extra], escala: escala23, pao: vazio, escalaEnviada: true, paoEnviado: false }
    const avisos = avisosDoRecibo(dia, { cargas: ['104873', '104874'], nfs: 4 })
    expect(avisos.some(a => a.texto.includes('104873') && a.tipo === 'sem_escala')).toBe(false)
    expect(avisos.filter(a => a.tipo === 'cargas_repetidas').map(a => a.texto)).toEqual([
      '2 cargas de dias anteriores vieram de novo no romaneio (4 notas), já entregues e fora da escala de hoje. Não entram na conta de hoje: 104873, 104874.',
    ])
  })
  it('sem a informacao das repetidas (leitura falhou): continua como antes', () => {
    const extra: LinhaRomaneio[] = [{ carga: '104873', destino: '', placa: 'RQV6I51', motorista: '', ajudantes: [], nf: 'x', clienteCodigo: '', clienteNome: '', endereco: '' }]
    const avisos = avisosDoRecibo({ romaneio: [...romaneio23, ...extra], escala: escala23, pao: vazio, escalaEnviada: true, paoEnviado: false })
    expect(avisos.some(a => a.tipo === 'sem_escala' && a.texto.includes('104873'))).toBe(true)
  })
})
