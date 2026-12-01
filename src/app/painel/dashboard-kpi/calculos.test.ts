import { describe, it, expect } from 'vitest'
import { intervalo, intervaloAnterior, agregar, tomDoCliente, kmPorDia } from './calculos'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DiaKpi } from '@/lib/kpi-romaneio/dashboard-kpis'
import type { ResumoGeracao } from '@/lib/kpi-romaneio/resumo-dashboard'

const carga = (placa: string, plan: number, conf: number, km: number, op: number, pe: number) => ({
  carga: '1', placa, destino: 'X', motorista: 'M', nfPlanejado: plan, nfConfirmadas: conf, km, saida: '07:00', chegada: '17:00', tempoOperacaoMin: op, tempoMedioMin: pe,
})
const dia = (data: string, r: Partial<ResumoGeracao>): DiaKpi => ({
  data, arquivoNome: null, inseridoPor: null, inseridoEm: '',
  resumo: { versao: 1, taxa: null, nfsNaConta: null, entregues: null, pendentes: 0, semRastreador: 0, foraDaConta: null, cargas: [], motivos: {}, ...r },
})

describe('dashboard por cliente: calculos', () => {
  it('intervalos de dia, semana (segunda a domingo), mes e ano', () => {
    expect(intervalo('dia', '2026-10-02', '', '')).toEqual(['2026-10-02', '2026-10-02'])
    expect(intervalo('semana', '2026-10-02', '', '')).toEqual(['2026-09-28', '2026-10-04'])
    expect(intervalo('mes', '2026-09-15', '', '')).toEqual(['2026-09-01', '2026-09-30'])
    expect(intervalo('ano', '2026-09-15', '', '')).toEqual(['2026-01-01', '2026-12-31'])
    expect(intervaloAnterior(['2026-09-28', '2026-10-04'])).toEqual(['2026-09-21', '2026-09-27'])
  })

  it('taxa ponderada pelas NFs e dia parcial fora dos totais', () => {
    const a = agregar([
      dia('2026-10-01', { taxa: 90, entregues: 90, nfsNaConta: 100, pendentes: 10, cargas: [carga('AAA', 50, 45, 100, 600, 20)], motivos: { 'Não foi ao cliente': 10 } }),
      dia('2026-10-02', { taxa: 100, entregues: 300, nfsNaConta: 300, cargas: [carga('AAA', 60, 60, 200, 500, 10)] }),
      dia('2026-10-03', { taxa: 50, entregues: 5, nfsNaConta: 10, aguardando: 900, cargas: [carga('AAA', 10, 5, 50, 0, 0)] }),
    ])
    expect(a.taxa).toBe(97.5) // 390/400, sem o parcial
    expect(a.diasParciais).toBe(1)
    expect(a.km).toBe(300)
    expect(a.serie).toHaveLength(3)
    expect(a.placas[0]).toMatchObject({ placa: 'AAA', dias: 2, nfPlanejado: 110, nfConfirmadas: 105, operacaoMedia: 550, porEntregaMedia: 15 })
    expect(a.motivos).toEqual({ 'Não foi ao cliente': 10 })
  })

  it('duas cargas da mesma placa no mesmo dia viram um dia so\' no painel (RBJ9I44 25/11)', () => {
    const a = agregar([dia('2026-11-25', { taxa: 80, entregues: 40, nfsNaConta: 50, cargas: [carga('RBJ9I44', 26, 3, 10, 100, 5), { ...carga('RBJ9I44', 33, 31, 20, 200, 5), carga: '2' }] })])
    const p = a.placas.find(x => x.placa === 'RBJ9I44')!
    expect(p.dias).toBe(1)
    expect(p.porDia).toHaveLength(1)
    expect(p.porDia[0]).toMatchObject({ nfPlanejado: 59, nfConfirmadas: 34 })
  })

  it('placa sem rastreador (km 0, todas as NFs sem rastreador): km sem dado, nao 0 (RQQ5B81)', () => {
    const c1 = { ...carga('RQQ5B81', 30, 30, 0, 0, 0), nfSemRastreador: 30 }
    const a = agregar([dia('2026-11-26', { taxa: 100, entregues: 30, nfsNaConta: 30, cargas: [c1] })])
    const p = a.placas.find(x => x.placa === 'RQQ5B81')!
    expect(p.km).toBeNull()
    expect(p.porDia[0].km).toBeNull()
  })

  it('KM/dia na semana: media dos dias com km, nao a soma', () => {
    const a = agregar([
      dia('2026-11-24', { taxa: 100, entregues: 10, nfsNaConta: 10, cargas: [carga('AAA', 10, 10, 100, 300, 5)] }),
      dia('2026-11-25', { taxa: 100, entregues: 10, nfsNaConta: 10, cargas: [carga('AAA', 10, 10, 120, 300, 5)] }),
    ])
    const p = a.placas[0]
    expect(p.km).toBe(220)
    expect(kmPorDia(p)).toBe(110)
  })

  it('km e operacao da placa repetidos nas 2 cargas do dia contam 1x (RQO1B27 26/11: 248 km, nao 496)', () => {
    const c1 = { ...carga('RQO1B27', 33, 30, 248.1, 703, 10), carga: '103272' }
    const c2 = { ...carga('RQO1B27', 1, 1, 248.1, 703, 10), carga: 'PAO-9' }
    const outra = { ...carga('BBB2B22', 10, 10, 50, 400, 10), carga: '9' }
    const a = agregar([dia('2026-11-26', { taxa: 100, entregues: 41, nfsNaConta: 44, cargas: [c1, c2, outra] })])
    const p = a.placas.find(x => x.placa === 'RQO1B27')!
    expect(p.km).toBeCloseTo(248.1)
    expect(p.operacaoMedia).toBe(703)
    expect(p.porDia[0]).toMatchObject({ km: 248.1, operacao: 703 })
    expect(a.km).toBeCloseTo(298.1)
    expect(a.serie[0].km).toBeCloseTo(298.1)
    expect(a.operacaoMedia).toBe(551.5)
  })

  it('placa com NFs fora da conta (sem rastreador / troca) nao derruba a taxa da placa', () => {
    const a = agregar([
      dia('2026-10-03', { taxa: 100, entregues: 10, nfsNaConta: 10, cargas: [
        { ...carga('TTL5J17', 14, 0, 15, 0, 0), nfForaDaConta: 14 },
        { ...carga('RBG4F53', 30, 10, 100, 500, 15), carga: '2', nfForaDaConta: 20 },
      ] }),
    ])
    const ttl = a.placas.find(p => p.placa === 'TTL5J17')!
    const rbg = a.placas.find(p => p.placa === 'RBG4F53')!
    expect(ttl.taxa).toBeNull()
    expect(rbg.taxa).toBe(100) // 10 de 10 na conta
  })

  it('carga sem NF confirmada nao entra no tempo por entrega', () => {
    const a = agregar([dia('2026-10-01', { cargas: [carga('AAA', 10, 0, 15, 0, 564), carga('BBB', 10, 10, 100, 500, 20)] })])
    expect(a.porEntregaMedia).toBe(20)
    expect(a.placas.find(p => p.placa === 'AAA')?.porEntregaMedia).toBeNull()
  })
})

// KPI-06 (auditoria 03/11): Histórico, Inserir e drawer da placa pintavam com 95.
describe('cor da taxa com a meta do cliente (KPI-06)', () => {
  it('96,9% na Nutry (meta 97) não sai "ok"; na RQ (meta 93) sai', () => {
    expect(tomDoCliente(96.9, 'nutrimax')).not.toBe('ok')
    expect(tomDoCliente(97, 'nutrimax')).toBe('ok')
    expect(tomDoCliente(96.9, 'rioquality')).toBe('ok')
  })
  it('nenhuma tela do Dashboard chama tom() sem a meta', () => {
    for (const f of ['historico-kpi.tsx', 'inserir-kpi.tsx', 'placa-drawer.tsx']) {
      const src = readFileSync(join(__dirname, f), 'utf8')
      expect(src, f).not.toMatch(/\btom\(/)
    }
  })
})

// Invariante (01/12, operação de 23:26 vista pelo cliente): km e tempoOperacaoMin
// são do DIA DA PLACA e vêm repetidos em cada carga dela. Uma 2ª carga da mesma
// placa no mesmo dia (normal + pão) nunca pode mudar km nem operação.
describe('invariante: km e operação são por placa-dia', () => {
  const base = [
    dia('2026-11-24', { taxa: 100, entregues: 30, nfsNaConta: 30, cargas: [carga('AAA1A11', 20, 20, 180, 600, 15), carga('BBB2B22', 10, 10, 90, 420, 20)] }),
    dia('2026-11-25', { taxa: 100, entregues: 25, nfsNaConta: 25, cargas: [carga('AAA1A11', 25, 25, 210, 650, 14)] }),
  ]
  const comSegundaCarga = base.map(d => ({
    ...d,
    resumo: { ...d.resumo, cargas: d.resumo.cargas.flatMap(c => [c, { ...c, carga: `PAO-${c.carga}`, nfPlanejado: 1, nfConfirmadas: 1 }]) },
  }))
  const a = agregar(base)
  const b = agregar(comSegundaCarga)

  it('totais, série e médias do período não mudam', () => {
    expect(b.km).toBeCloseTo(a.km)
    expect(b.operacaoMedia).toBe(a.operacaoMedia)
    expect(b.serie.map(s => s.km)).toEqual(a.serie.map(s => s.km))
  })

  it('cada placa: km, km/dia, operação e cada dia do drawer não mudam', () => {
    for (const pa of a.placas) {
      const pb = b.placas.find(p => p.placa === pa.placa)!
      expect(pb.km, pa.placa).toBeCloseTo(pa.km!)
      expect(kmPorDia(pb), pa.placa).toBeCloseTo(kmPorDia(pa)!)
      expect(pb.operacaoMedia, pa.placa).toBe(pa.operacaoMedia)
      expect(pb.porDia.map(d => [d.data, d.km, d.operacao]), pa.placa).toEqual(pa.porDia.map(d => [d.data, d.km, d.operacao]))
    }
  })
})
