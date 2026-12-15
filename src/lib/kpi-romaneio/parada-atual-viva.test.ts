import { describe, it, expect } from 'vitest'
import { tirarQuemSaiuDaParada } from './parada-atual-viva'

// 15/12 RQU7G48 (CREMOJU, Araruama): parada 09:41-10:59 a <=8 m, saiu 11:00.
// O aviso "+1 h no cliente" so' e' refeito no calculo de 10 em 10 min e ainda
// mostrava 1:27:19 as ~11:08 -- a operacao achou que contava ate o proximo cliente.
const PARADA = { lat: -22.8741199, lng: -42.3404466 }
type P = { placa: string; paradaAtual: { inicio: string; nf: string | null; cliente: string | null; lat?: number; lng?: number } | null }
const placa = (p: string, paradaAtual: P['paradaAtual']): P => ({ placa: p, paradaAtual })

describe('tirarQuemSaiuDaParada', () => {
  const r = () => ({
    marca: 'calc-1',
    placas: [
      placa('RQU7G48', { inicio: '2026-12-15T12:41:15.000Z', nf: '1', cliente: 'CREMOJU', ...PARADA }),
      placa('RBG2D21', { inicio: '2026-12-15T12:50:00.000Z', nf: '2', cliente: 'OLIVA', lat: -22.9, lng: -43.2 }),
      placa('RQV1A11', null),
    ],
  })

  it('carro a 271 m do ponto da parada sai do aviso e a marca muda (a tela baixa de novo)', () => {
    const pos = new Map([['RQU7G48', { lat: -22.8717, lng: -42.3394 }], ['RBG2D21', { lat: -22.9, lng: -43.2 }]])
    const out = tirarQuemSaiuDaParada(r(), pos)
    expect(out.placas.find(p => p.placa === 'RQU7G48')!.paradaAtual).toBeNull()
    expect(out.placas.find(p => p.placa === 'RBG2D21')!.paradaAtual).not.toBeNull()
    expect(out.marca).toBe('calc-1|saiu:RQU7G48')
  })

  it('carro ainda no ponto (8 m, oscilacao do GPS) continua no aviso e a marca fica igual', () => {
    const pos = new Map([['RQU7G48', { lat: -22.87419, lng: -42.34052 }]])
    const out = tirarQuemSaiuDaParada(r(), pos)
    expect(out.placas[0].paradaAtual).not.toBeNull()
    expect(out.marca).toBe('calc-1')
  })

  it('sem posicao agora, ou parada sem ponto (calculo antigo), nao tira ninguem', () => {
    const semPonto = { marca: 'c', placas: [placa('RQU7G48', { inicio: 'x', nf: null, cliente: null })] }
    expect(tirarQuemSaiuDaParada(semPonto, new Map([['RQU7G48', { lat: 0, lng: 0 }]])).placas[0].paradaAtual).not.toBeNull()
    expect(tirarQuemSaiuDaParada(r(), new Map()).marca).toBe('calc-1')
  })

  it('placas com parada atual: so as que precisam de posicao', async () => {
    const { placasComParadaAtual } = await import('./parada-atual-viva')
    expect(placasComParadaAtual(r())).toEqual(['RQU7G48', 'RBG2D21'])
  })
})
