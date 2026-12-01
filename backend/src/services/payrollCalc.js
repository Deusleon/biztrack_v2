/**
 * Monthly payroll amounts used on the payslip.
 * NSSF is 10% of basic pay from the employee and 10% from the employer.
 * PAYE is worked out on basic pay after the employee's NSSF, in these monthly bands:
 *   first 270,000 at 0%, then up to 520,000 at 8%, up to 760,000 at 20%,
 *   up to 1,000,000 at 25%, and the rest at 30%.
 * The bands live here so a later tax change does not touch billing or the package catalog.
 */
const PAYE_BANDS = [
  { upTo: 270000, rate: 0 },
  { upTo: 520000, rate: 0.08 },
  { upTo: 760000, rate: 0.2 },
  { upTo: 1000000, rate: 0.25 },
  { upTo: Infinity, rate: 0.3 },
];

export function payrollAmounts(basicSalary, { nssfMember = true } = {}) {
  const basic = Math.max(0, Math.round(Number(basicSalary) || 0));
  const nssf = nssfMember ? Math.round(basic * 0.1) : 0;
  const employerNssf = nssf;
  const taxable = Math.max(0, basic - nssf);
  let paye = 0;
  let previous = 0;
  for (const band of PAYE_BANDS) {
    const top = Math.min(taxable, band.upTo);
    const slice = Math.max(0, top - previous);
    paye += slice * band.rate;
    previous = band.upTo;
    if (taxable <= band.upTo) break;
  }
  paye = Math.round(paye);
  const net = Math.max(0, basic - nssf - paye);
  return { basic, nssf, employerNssf, taxable, paye, net };
}
