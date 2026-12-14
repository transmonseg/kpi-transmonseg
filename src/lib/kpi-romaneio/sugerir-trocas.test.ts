import { describe, it, expect } from 'vitest'
import { sugerirTrocas, placasDoCarroPorCarga } from './sugerir-trocas'
import type { UnitracParadaRow } from '@/lib/kpi/matcher'

const M = 1 / 111_195
const parada = (placa: string, lat: number, lng: number, classificacao: 'FORA_BASE' | 'BASE' = 'FORA_BASE') =>
  ({ id: `${placa}-${lat}`, placa_norm: placa, classificacao, lat, lng, chegada: '2026-10-06T09:00:00Z', saida: '2026-10-06T09:05:00Z', fim_real: '2026-10-06T09:05:00Z' }) as unknown as UnitracParadaRow

// PAO-3 06/10: escala TTK8A87 (na base), quem rodou foi RQR2G85 (fora da escala).
const enderecos = [0, 1, 2, 3].map(i => ({ carga: 'PAO-3', placa: 'TTK8A87', endereco: `RUA ${i}, 10`, lat: -22.98 + i * 2000 * M, lng: -43.22 }))

describe('sugerirTrocas', () => {
  it('escalado parado na base e carro fora da escala nos enderecos: sugere a troca', () => {
    const paradas = new Map([
      ['TTK8A87', [parada('TTK8A87', -22.81, -43.27, 'BASE')]],
      ['RQR2G85', enderecos.slice(0, 3).map(e => parada('RQR2G85', e.lat + 50 * M, e.lng))],
      ['TOS1I21', [parada('TOS1I21', enderecos[0].lat, enderecos[0].lng)]],
    ])
    expect(sugerirTrocas(enderecos, paradas)).toEqual([
      { carga: 'PAO-3', placaEscala: 'TTK8A87', placaSugerida: 'RQR2G85', enderecosVisitados: 3, enderecosDaCarga: 4, modo: 'redirecionar', motivo: 'livre' },
    ])
  })

  it('escalado com 2 cargas e dia rodando: espera (RQV6G75/104234 07/12); dia encerrado: sugere', () => {
    // A 1a carga do escalado fica longe; a 2a (enderecos) ele ainda nao comecou.
    const outraCarga = [0, 1].map(i => ({ carga: '104184', placa: 'TTK8A87', endereco: `AV ${i}, 1`, lat: -22.70 + i * 2000 * M, lng: -43.40 }))
    const paradas = new Map([
      ['TTK8A87', outraCarga.map(e => parada('TTK8A87', e.lat, e.lng))],
      ['RQR2G85', enderecos.slice(0, 3).map(e => parada('RQR2G85', e.lat + 50 * M, e.lng))],
    ])
    const pontos = [...outraCarga, ...enderecos]
    expect(sugerirTrocas(pontos, paradas, { diaEmAndamento: true })).toEqual([])
    expect(sugerirTrocas(pontos, paradas, { diaEmAndamento: false }).map(s => [s.carga, s.placaSugerida])).toEqual([['PAO-3', 'RQR2G85']])
  })

  it('escalado passou nos enderecos da carga: nao sugere nada', () => {
    const paradas = new Map([
      ['TTK8A87', [parada('TTK8A87', enderecos[0].lat, enderecos[0].lng)]],
      ['RQR2G85', enderecos.map(e => parada('RQR2G85', e.lat, e.lng))],
    ])
    expect(sugerirTrocas(enderecos, paradas)).toEqual([])
  })

  // F1-02 (plano 23/10, KN-02): antes carro com carga propria grande nunca
  // era candidato -- 16/10 o RBI0J25 (com carga) fez 23 dos 33 pontos do
  // TOS0G53 e nada foi sugerido. Agora vale quando o que ele fez na carga do
  // outro fica LONGE da propria rota (> 1 km): "carga absorvida".
  it('carro com carga propria GRANDE longe dali que parou nos enderecos: sugere como carga absorvida (F1-02)', () => {
    const outra = [0, 1, 2, 3].map(i => ({ carga: '999', placa: 'RQR2G85', endereco: `RUA X, ${i}`, lat: -21 - i * 0.05, lng: -41 }))
    const paradas = new Map([
      ['TTK8A87', []],
      ['RQR2G85', enderecos.map(e => parada('RQR2G85', e.lat, e.lng))],
      ['TOS1I21', [parada('TOS1I21', enderecos[0].lat, enderecos[0].lng)]],
    ])
    expect(sugerirTrocas([...enderecos, ...outra], paradas)).toEqual([
      { carga: 'PAO-3', placaEscala: 'TTK8A87', placaSugerida: 'RQR2G85', enderecosVisitados: 4, enderecosDaCarga: 4, modo: 'redirecionar', motivo: 'absorvida' },
    ])
  })

  it('carro livre e carro de carga grande empatados no topo: fica o livre (regra antiga primeiro)', () => {
    const outra = [0, 1, 2, 3].map(i => ({ carga: '999', placa: 'TOS1I21', endereco: `RUA X, ${i}`, lat: -21 - i * 0.05, lng: -41 }))
    const paradas = new Map([
      ['TTK8A87', []],
      ['RQR2G85', enderecos.slice(0, 3).map(e => parada('RQR2G85', e.lat, e.lng))],
      ['TOS1I21', enderecos.slice(0, 3).map(e => parada('TOS1I21', e.lat, e.lng))],
    ])
    expect(sugerirTrocas([...enderecos, ...outra], paradas).map(s => s.placaSugerida)).toEqual(['RQR2G85'])
  })

  it('escalado andou ate a rua da base (parada fora da base longe da carga): ainda sugere (TTI6E49 06/10)', () => {
    const paradas = new Map([
      ['TTK8A87', [parada('TTK8A87', -22.81, -43.265)]],
      ['RQR2G85', enderecos.slice(0, 3).map(e => parada('RQR2G85', e.lat, e.lng))],
    ])
    expect(sugerirTrocas(enderecos, paradas).map(x => x.placaSugerida)).toEqual(['RQR2G85'])
  })

  it('empate entre dois candidatos: nao sugere', () => {
    const paradas = new Map([
      ['TTK8A87', []],
      ['RQR2G85', enderecos.slice(0, 2).map(e => parada('RQR2G85', e.lat, e.lng))],
      ['TOS1I21', enderecos.slice(2, 4).map(e => parada('TOS1I21', e.lat, e.lng))],
    ])
    expect(sugerirTrocas(enderecos, paradas)).toEqual([])
  })

  // 08/10 (Erica): UNN6G81 (21 NFs) ficou na base e o RQV5F67, MESMO motorista e
  // com 1 NF propria, rodou a carga inteira -- o aviso so' olhava carro sem carga.
  it('carro com so\' 1 endereco proprio que rodou a carga do outro: sugere (UNN6G81 x RQV5F67 08/10)', () => {
    const carga = [0, 1, 2, 3, 4].map(i => ({ carga: '99621', placa: 'UNN6G81', endereco: `AV ${i}, 5`, lat: -22.5 + i * 3000 * M, lng: -42.0 }))
    const propria = { carga: '99698', placa: 'RQV5F67', endereco: 'RUA LONGE, 1', lat: -23.5, lng: -43.5 }
    const paradas = new Map([
      ['UNN6G81', [parada('UNN6G81', -22.8, -43.2, 'BASE')]],
      ['RQV5F67', [...carga.slice(0, 4).map(e => parada('RQV5F67', e.lat + 30 * M, e.lng)), parada('RQV5F67', propria.lat, propria.lng)]],
    ])
    expect(sugerirTrocas([...carga, propria], paradas)).toEqual([
      { carga: '99621', placaEscala: 'UNN6G81', placaSugerida: 'RQV5F67', enderecosVisitados: 4, enderecosDaCarga: 5, modo: 'redirecionar', motivo: 'livre' },
    ])
  })
  it('carro com carga propria grande (fez a sua) nao e candidato', () => {
    const a = [0, 1, 2, 3].map(i => ({ carga: 'A', placa: 'AAA1A11', endereco: `A${i}`, lat: -22.5 + i * 3000 * M, lng: -42.0 }))
    const b = [0, 1, 2, 3].map(i => ({ carga: 'B', placa: 'BBB2B22', endereco: `B${i}`, lat: -22.5 + i * 3000 * M, lng: -42.0 + 0.0003 }))
    const paradas = new Map([['AAA1A11', [parada('AAA1A11', -22.8, -43.2, 'BASE')]], ['BBB2B22', [...b.map(e => parada('BBB2B22', e.lat, e.lng))]]])
    expect(sugerirTrocas([...a, ...b], paradas)).toEqual([])
  })

  // 26/11 (Ana): 3 trocas de manha', so' 1 sugerida -- o carro trocado ainda
  // nao tinha feito metade da carga.
  const dez = Array.from({ length: 10 }, (_, i) => ({ carga: '103272', placa: 'RQV8A12', endereco: `R ${i}`, lat: -22.9 + i * 2000 * M, lng: -43.3 }))
  it('escalado em 0 enderecos e outro carro ja em 3 de 10: sugere cedo', () => {
    const paradas = new Map([
      ['RQV8A12', [parada('RQV8A12', -22.81, -43.27, 'BASE')]],
      ['RQO1B27', dez.slice(0, 3).map(e => parada('RQO1B27', e.lat, e.lng))],
    ])
    expect(sugerirTrocas(dez, paradas).map(s => s.placaSugerida)).toEqual(['RQO1B27'])
  })
  it('escalado ja fez 1 endereco: continua exigindo metade', () => {
    const paradas = new Map([
      ['RQV8A12', [parada('RQV8A12', dez[9].lat, dez[9].lng)]],
      ['RQO1B27', dez.slice(0, 3).map(e => parada('RQO1B27', e.lat, e.lng))],
    ])
    expect(sugerirTrocas(dez, paradas)).toEqual([])
  })
  // 14/12 (grupo): 104794 escalada no RQV9E37, rodada pelo TOS1H26. As 10:41
  // o 1H26 ja' tinha 12 de 27 enderecos; o 9E37 passou em 3 fazendo o Pao nas
  // mesmas ruas de Macae' -- como nao era zero, esperava metade (14).
  const vinte = Array.from({ length: 20 }, (_, i) => ({ carga: '104794', placa: 'RQV9E37', endereco: `M ${i}`, lat: -22.38 + i * 2000 * M, lng: -41.78 }))
  it('outro carro com 4x o que o escalado fez: sugere cedo (9E37 -> 1H26, 14/12)', () => {
    const paradas = new Map([
      ['RQV9E37', vinte.slice(17, 19).map(e => parada('RQV9E37', e.lat, e.lng))],
      ['TOS1H26', vinte.slice(0, 8).map(e => parada('TOS1H26', e.lat, e.lng))],
    ])
    expect(sugerirTrocas(vinte, paradas).map(s => s.placaSugerida)).toEqual(['TOS1H26'])
  })
  it('outro carro com menos de 4x o escalado: continua exigindo metade', () => {
    const paradas = new Map([
      ['RQV9E37', vinte.slice(17, 19).map(e => parada('RQV9E37', e.lat, e.lng))],
      ['TOS1H26', vinte.slice(0, 7).map(e => parada('TOS1H26', e.lat, e.lng))],
    ])
    expect(sugerirTrocas(vinte, paradas)).toEqual([])
  })
  it('so 2 enderecos de 10 com escalado em 0: ainda nao sugere', () => {
    const paradas = new Map([['RQV8A12', []], ['RQO1B27', dez.slice(0, 2).map(e => parada('RQO1B27', e.lat, e.lng))]])
    expect(sugerirTrocas(dez, paradas)).toEqual([])
  })
})

describe('placasDoCarroPorCarga (F1-04 b: mesmo número de carro do JAC)', () => {
  it('carro 16 de hoje sem placa válida: placa da frota que o carro 16 usou antes (já com a troca do dia aplicada)', () => {
    const hoje = [{ carga: 'PAO-7', placa: 'RQO-5E38', numeroCarro: '16' }, { carga: 'PAO-1', placa: '', numeroCarro: '36' }]
    const anteriores = [
      { data: '2026-10-15', linhas: [{ carga: 'PAO-9', placa: 'RQO-5E38', numeroCarro: '16' }, { carga: 'PAO-1', placa: 'TTI-9B98', numeroCarro: '36' }] },
      { data: '2026-10-14', linhas: [{ carga: 'PAO-1', placa: 'RQV-8J31', numeroCarro: '36' }] },
      { data: '2026-10-13', linhas: [{ carga: 'PAO-1', placa: 'RBI-1J86', numeroCarro: '36' }] },
    ]
    const trocas = [{ data: '2026-10-15', carga: 'PAO-9', placaEscala: 'RQO5E38', placaReal: 'TOS5E38' }]
    const frota = ['TOS5E38', 'RQV8J31', 'RBI1J86']
    const m = placasDoCarroPorCarga(hoje, anteriores, trocas, frota)
    expect(m.get('PAO-7')).toEqual(['TOS5E38'])
    // TTI9B98 fora da frota fica de fora; mais recente primeiro
    expect(m.get('PAO-1')).toEqual(['RQV8J31', 'RBI1J86'])
  })
  it('linha sem número do carro (pão guardado antes do F1-04): nada', () => {
    expect(placasDoCarroPorCarga([{ carga: 'PAO-1', placa: '' }], [{ data: '2026-10-14', linhas: [{ carga: 'PAO-1', placa: 'RBI1J86' }] }], [], ['RBI1J86']).size).toBe(0)
  })
})
