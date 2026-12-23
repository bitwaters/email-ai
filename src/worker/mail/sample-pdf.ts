// Minimal one-page document for the simulated mailbox and the parser regression.
export function pdf(text: string) {
  const stream = 'BT /F1 10 Tf 20 40 Td (' + text + ') Tj ET'
  const rows = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 500] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  let output = '%PDF-1.5\n',
    xref = 'xref\n0 6\n0000000000 65535 f \n'
  rows.forEach((r, i) => {
    xref += String(output.length).padStart(10, '0') + ' 00000 n \n'
    output += i + 1 + ' 0 obj\n' + r + '\nendobj\n'
  })
  return Buffer.from(
    output + xref + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + output.length + '\n%%EOF'
  )
}
