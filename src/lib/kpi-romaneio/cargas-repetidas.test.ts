import { describe, expect, it, vi } from 'vitest'
import { separarCargasRepetidas, tirarCargasRepetidas, type NfAnterior } from './cargas-repetidas'
import type { LinhaEscala, LinhaRomaneio } from './types'

const linhas = (carga: string, n: number) => Array.from({ length: n }, (_, i) => ({ carga, nf: `${carga}-${i}`, placa: 'RQV6I51' }) as unknown as LinhaRomaneio)
const escala = (...cargas: string[]) => cargas.map(carga => ({ carga }) as unknown as LinhaEscala)
const antes = (carga: string, n: number, entregues: number): NfAnterior[] => Array.from({ length: n }, (_, i) => ({ carga, nf: `${carga}-${i}`, entregue: i < entregues }))

describe('separarCargasRepetidas (romaneio de 09/12 com cargas de 08/12)', () => {
  const romaneio = [...linhas('104254', 10), ...linhas('104367', 5)]
  it('fora da escala, inteira em dia anterior e entregue: sai', () => {
    const r = separarCargasRepetidas(romaneio, escala('104367'), antes('104254', 10, 9))
    expect(r.cargas).toEqual(['104254'])
    expect(r.nfs).toBe(10)
    expect(r.romaneio.map(l => l.carga)).toEqual(Array(5).fill('104367'))
  })
  it('na escala do dia (voltou pra rua): fica', () => {
    expect(separarCargasRepetidas(romaneio, escala('104254', '104367'), antes('104254', 10, 10)).cargas).toEqual([])
  })
  it('nao entregue antes: fica', () => {
    expect(separarCargasRepetidas(romaneio, escala('104367'), antes('104254', 10, 7)).cargas).toEqual([])
  })
  it('com NF nova na carga: fica', () => {
    expect(separarCargasRepetidas(romaneio, escala('104367'), antes('104254', 9, 9)).cargas).toEqual([])
  })
  it('sem escala nao tira nada', () => {
    expect(separarCargasRepetidas(romaneio, [], antes('104254', 10, 10)).cargas).toEqual([])
  })
  it('romaneio inteiro repetido nunca esvazia o dia', () => {
    const so = linhas('104254', 10)
    expect(separarCargasRepetidas(so, escala('104367'), antes('104254', 10, 10)).romaneio).toHaveLength(10)
  })
  it('entregue em um dia e pendente no outro conta como entregue', () => {
    const r = separarCargasRepetidas(romaneio, escala('104367'), [...antes('104254', 10, 10), ...antes('104254', 10, 0)])
    expect(r.cargas).toEqual(['104254'])
  })
})

describe('tirarCargasRepetidas', () => {
  const romaneio = [...linhas('104254', 2), ...linhas('104367', 2)]
  it('tudo na escala: nao consulta o banco', async () => {
    const ler = vi.fn()
    await tirarCargasRepetidas({ data: '2026-12-09', romaneio, escala: escala('104254', '104367') }, () => {}, ler)
    expect(ler).not.toHaveBeenCalled()
  })
  it('leitura falhou: mantem o romaneio e avisa', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const aoFalhar = vi.fn()
    const r = await tirarCargasRepetidas({ data: '2026-12-09', romaneio, escala: escala('104367') }, aoFalhar, async () => { throw new Error('banco fora') })
    expect(r.romaneio).toHaveLength(4)
    expect(aoFalhar).toHaveBeenCalledOnce()
  })
})
