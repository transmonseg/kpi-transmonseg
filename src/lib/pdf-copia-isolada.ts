// 21/12 (Ana): "Escala 21-12.pdf" não era reconhecida na 1a vez ("bad XRef
// entry") e na 2a sim. O pdf.js do pdf-parse copia o Buffer recebido com
// `new Buffer(...)`, que para arquivo menor que metade do Buffer.poolSize (32 KB
// no Node 24) cai na memória compartilhada do Node; o leitor pode então pegar o
// começo de OUTRO PDF lido antes (a escala de ontem). Romaneio e pão são
// grandes e escapavam. Uint8Array puro nunca usa essa memória.
/** Cópia isolada do PDF: passar SEMPRE por aqui antes do pdf-parse. */
export function copiaIsolada(buf: Uint8Array): Buffer {
  return new Uint8Array(buf) as unknown as Buffer
}
