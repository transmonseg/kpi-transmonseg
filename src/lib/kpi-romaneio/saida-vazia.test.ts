import { describe, expect, it } from 'vitest'
import { avisoSaidaVazia, placasRodandoSemSaida } from './saida-vazia'

const p = (placa: string, saidaBase: string | null, km: number | null, feitas = 0) => ({ placa, saidaBase, km, feitas })

describe('placasRodandoSemSaida', () => {
  it('pega só quem rodou (km ou entrega) e está sem saída', () => {
    const r = placasRodandoSemSaida([
      p('RQP0D68', null, 106.7, 23),
      p('RQU5J45', null, 3.8),
      p('RBJ7H78', null, 0.4),
      p('LLD4202', null, null),
      p('RQV9E67', null, 0, 2),
      p('RQT0J15', '2026-12-07T06:53:00-03:00', 33),
    ])
    expect(r.map(x => x.placa)).toEqual(['RQP0D68', 'RQU5J45', 'RQV9E67'])
  })
})

describe('avisoSaidaVazia', () => {
  it('sem placa rodando sem saída: nada', async () => {
    expect(await avisoSaidaVazia([p('A', '2026-12-07T06:00:00-03:00', 10)], '2026-12-07', async () => { throw new Error('não chama') })).toBeNull()
  })
  it('mostra o que a ponte diz agora', async () => {
    const consultar = async () => new Map([['RQP0D68', { saidaBase: '2026-11-30T06:59:14.120Z', chegadaBase: null, kmPercorrido: 1 }]])
    const r = await avisoSaidaVazia([p('RQP0D68', null, 106.7, 23), p('X', null, 5)], '2026-11-30', consultar)
    expect(r).toBe('saida vazia em placa que rodou: RQP0D68 (km 106.7, 23 feitas) ponte agora: 06:59; X (km 5, 0 feitas) ponte agora: placa fora da resposta')
  })
  it('ponte falhando vira texto, nunca exceção', async () => {
    const r = await avisoSaidaVazia([p('A', null, 5)], '2026-12-07', async () => { throw new Error('x') })
    expect(r).toContain('A (km 5, 0 feitas) ponte agora: ponte falhou')
  })
})
