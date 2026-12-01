import { useEffect, useState } from 'react';
import MainLayout from '../../components/MainLayout';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { useLanguage } from '../../contexts/LanguageContext';
import { useStore } from '../../contexts/StoreContext';
import { useStoreSettings } from '../../hooks/useStoreSettings';
import { payrollService } from '../../services/api';
import { DataTable, ConfirmModal, Button, RowActions, ACTION_ICONS, Select } from '../../components/ui';
import FormModal from '../../components/ui/FormModal';
import { formatCurrency } from '../../utils/numberUtils';
import { businessToday } from '../../utils/businessTime';
import { t } from '../../utils/i18n';

function monthChoices(lang) {
  const now = businessToday();
  const out = [];
  let year = now.year;
  let month = now.month;
  for (let i = 0; i < 18; i += 1) {
    const label = new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString(lang === 'sw' ? 'sw-TZ' : 'en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    out.push({ value: `${year}-${month}`, label, year, month });
    month -= 1;
    if (month < 1) { month = 12; year -= 1; }
  }
  return out;
}

export default function PayRuns() {
  const { can } = useAuth();
  const { showSuccess, showError } = useToast();
  const { lang } = useLanguage();
  const { currentStore } = useStore();
  const { settings } = useStoreSettings();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [period, setPeriod] = useState(() => monthChoices(lang)[0].value);
  const [busy, setBusy] = useState(false);
  const [run, setRun] = useState(null);
  const [slip, setSlip] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const money = (v) => formatCurrency(Number(v) || 0, settings);
  const canManage = can('manage_payroll');
  const choices = monthChoices(lang);

  const load = () => {
    setLoading(true);
    payrollService.runs()
      .then((r) => setRows(r.data))
      .catch((err) => showError(err.message))
      .finally(() => setLoading(false));
  };
  useEffect(() => { load(); }, [currentStore?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const openRun = async (id) => {
    try {
      const res = await payrollService.run(id);
      setRun(res.data);
    } catch (err) { showError(err.message); }
  };

  const create = async () => {
    const chosen = choices.find((c) => c.value === period);
    if (!chosen) return;
    try {
      setBusy(true);
      const res = await payrollService.createRun({ year: chosen.year, month: chosen.month });
      showSuccess(res.message || t('pay_run_created', lang));
      setCreating(false);
      setRun(res.data);
      load();
    } catch (err) { showError(err.message); } finally { setBusy(false); }
  };

  const rebuild = async () => {
    try {
      setBusy(true);
      const res = await payrollService.rebuildRun(run.id);
      setRun(res.data);
      showSuccess(res.message || t('pay_run_rebuilt', lang));
      load();
    } catch (err) { showError(err.message); } finally { setBusy(false); }
  };

  const markPaid = async () => {
    try {
      setBusy(true);
      const res = await payrollService.payRun(run.id);
      setRun(res.data);
      showSuccess(res.message || t('pay_run_marked_paid', lang));
      load();
    } catch (err) { showError(err.message); } finally { setBusy(false); }
  };

  const remove = async () => {
    try {
      const res = await payrollService.removeRun(confirm.id);
      showSuccess(res.message || t('pay_run_deleted', lang));
      if (run?.id === confirm.id) setRun(null);
      load();
    } catch (err) { showError(err.message); }
    setConfirm(null);
  };

  const periodLabel = (row) => choices.find((c) => c.year === Number(row.period_year) && c.month === Number(row.period_month))?.label
    || `${row.period_year}-${String(row.period_month).padStart(2, '0')}`;

  const columns = [
    { key: 'period', label: t('pay_period', lang), render: (row) => <span className="font-medium text-gray-900">{periodLabel(row)}</span> },
    { key: 'employees', label: t('employees', lang), render: (row) => row.employees },
    { key: 'status', label: t('status', lang), render: (row) => t(row.status === 'paid' ? 'paid' : 'draft', lang) },
    { key: 'basic_salary', label: t('basic_salary', lang), align: 'right', render: (row) => money(row.basic_salary) },
    { key: 'net_pay', label: t('net_pay', lang), align: 'right', render: (row) => money(row.net_pay) },
  ];

  const lineColumns = [
    { key: 'full_name', label: t('full_name', lang), render: (row) => <button type="button" className="font-medium text-primary hover:underline" onClick={() => setSlip(row)}>{row.full_name}</button> },
    { key: 'basic_salary', label: t('basic_salary', lang), align: 'right', render: (row) => money(row.basic_salary) },
    { key: 'nssf', label: t('nssf', lang), align: 'right', render: (row) => money(row.nssf) },
    { key: 'paye', label: t('paye', lang), align: 'right', render: (row) => money(row.paye) },
    { key: 'net_pay', label: t('net_pay', lang), align: 'right', render: (row) => <span className="font-medium">{money(row.net_pay)}</span> },
  ];

  return (
    <MainLayout>
      <div className="space-y-4">
        <div className="page-header flex items-center justify-between flex-wrap gap-3">
          <div className="text-left">
            <h1 className="text-xl font-bold text-gray-900">{t('pay_runs', lang)}</h1>
            <p className="text-sm text-gray-500 mt-0.5">{currentStore?.name} · {t('pay_runs_desc', lang)}</p>
          </div>
          {canManage && <Button onClick={() => setCreating(true)}>{t('new_pay_run', lang)}</Button>}
        </div>
        <p className="text-xs text-gray-500 text-left">{t('payroll_calc_note', lang)}</p>
        <DataTable columns={columns} data={rows} loading={loading} emptyMessage={t('ui_nothing_yet', lang)}
          renderActions={(row) => <RowActions actions={[
            { label: t('view', lang), icon: ACTION_ICONS.view, onClick: () => openRun(row.id) },
            { label: t('delete', lang), icon: ACTION_ICONS.delete, variant: 'danger', onClick: () => setConfirm({ id: row.id, name: periodLabel(row) }), hidden: !canManage || row.status === 'paid' },
          ]} />} />
      </div>

      <FormModal isOpen={creating} onClose={() => !busy && setCreating(false)} size="md" title={t('new_pay_run', lang)}>
        <form onSubmit={(e) => { e.preventDefault(); create(); }} className="space-y-4" noValidate>
          <Select label={t('pay_period', lang)} placeholder={t('ph_pay_period', lang)} value={period} onChange={(e) => setPeriod(e.target.value)} options={choices.map((c) => ({ value: c.value, label: c.label }))} />
          <div className="flex justify-end gap-3">
            <Button type="submit" loading={busy}>{t('save', lang)}</Button>
            <Button type="button" variant="secondary" onClick={() => setCreating(false)}>{t('ui_cancel', lang)}</Button>
          </div>
        </form>
      </FormModal>

      <FormModal isOpen={!!run} onClose={() => !busy && setRun(null)} size="xl" title={run ? periodLabel(run) : t('pay_runs', lang)}>
        {run && (
          <div className="space-y-4 text-left">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <p className="text-sm text-gray-600">{t(run.status === 'paid' ? 'paid' : 'draft', lang)} · {run.items?.length || 0} {t('employees', lang)}</p>
              {canManage && run.status !== 'paid' && (
                <div className="flex gap-2">
                  <Button variant="secondary" loading={busy} onClick={rebuild}>{t('rebuild_pay_run', lang)}</Button>
                  <Button loading={busy} onClick={markPaid}>{t('mark_as_paid', lang)}</Button>
                </div>
              )}
            </div>
            <DataTable columns={lineColumns} data={run.items || []} emptyMessage={t('ui_nothing_yet', lang)} />
            <p className="text-xs text-gray-500">{t('payroll_calc_note', lang)}</p>
          </div>
        )}
      </FormModal>

      <FormModal isOpen={!!slip} onClose={() => setSlip(null)} size="md" title={t('payslip', lang)}>
        {slip && (
          <div className="space-y-3 text-left text-sm">
            <p className="text-base font-semibold text-gray-900">{slip.full_name}</p>
            <p className="text-gray-500">{slip.job_title || '—'}{run ? ` · ${periodLabel(run)}` : ''}</p>
            {[[ 'basic_salary', slip.basic_salary ], [ 'nssf', slip.nssf ], [ 'employer_nssf', slip.employer_nssf ], [ 'paye', slip.paye ], [ 'net_pay', slip.net_pay ]].map(([key, value]) => (
              <div key={key} className="flex items-center justify-between border-b border-gray-100 py-2">
                <span className="text-gray-500">{t(key, lang)}</span>
                <span className={key === 'net_pay' ? 'font-semibold text-gray-900' : 'text-gray-800'}>{money(value)}</span>
              </div>
            ))}
            <div className="flex justify-end"><Button variant="secondary" onClick={() => setSlip(null)}>{t('close', lang)}</Button></div>
          </div>
        )}
      </FormModal>

      <ConfirmModal isOpen={!!confirm} variant="danger" title={t('delete', lang)} confirmText={t('delete', lang)} cancelText={t('ui_cancel', lang)} message={t('ui_confirm_delete', lang, { name: confirm?.name })} onClose={() => setConfirm(null)} onConfirm={remove} />
    </MainLayout>
  );
}
