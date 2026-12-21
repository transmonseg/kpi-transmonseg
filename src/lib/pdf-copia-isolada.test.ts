// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { copiaIsolada } from './pdf-copia-isolada'

// eslint-disable-next-line @typescript-eslint/no-require-imports
const pdfParse = require('pdf-parse') as (b: Buffer) => Promise<{ text: string }>

/** PDF mínimo de 1 página; `enche` muda a posição dos objetos (como dias diferentes). */
function pdfCom(texto: string, enche: number): Buffer {
  const conteudo = `BT /F1 12 Tf 20 100 Td (${texto}) Tj ET`
  const objs = [
    `<< /Producer (${'x'.repeat(enche)}) >>`,
    '<< /Type /Catalog /Pages 3 0 R >>',
    '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 3 0 R /MediaBox [0 0 300 200] /Contents 5 0 R /Resources << /Font << /F1 6 0 R >> >> >>',
    `<< /Length ${conteudo.length} >>\nstream\n${conteudo}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let s = '%PDF-1.4\n'
  const pos: number[] = []
  objs.forEach((o, i) => { pos.push(s.length); s += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = s.length
  s += `xref\n0 7\n0000000000 65535 f \n${pos.map(p => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}`
  s += `trailer\n<< /Size 7 /Info 1 0 R /Root 2 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(s, 'latin1')
}

describe('copiaIsolada', () => {
  it('nao usa a memoria compartilhada do Node', () => {
    const c = copiaIsolada(Buffer.from('abc'))
    expect(c.buffer.byteLength).toBe(3)
    expect(Buffer.isBuffer(c)).toBe(false)
  })

  it('PDF pequeno de um dia depois do de outro dia: cada um sai com o proprio texto (escala 21/12)', async () => {
    const ontem = pdfCom('ESCALA ONTEM', 10), hoje = pdfCom('ESCALA HOJE', 300)
    for (let i = 0; i < 6; i++) {
      expect((await pdfParse(copiaIsolada(ontem))).text).toContain('ESCALA ONTEM')
      expect((await pdfParse(copiaIsolada(hoje))).text).toContain('ESCALA HOJE')
    }
  })
})
