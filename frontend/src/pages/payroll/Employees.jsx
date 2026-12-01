import { useState } from 'react';
import MainLayout from '../../components/MainLayout';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { useLanguage } from '../../contexts/LanguageContext';
import { useStore } from '../../contexts/StoreContext';
import { useStoreSettings } from '../../hooks/useStoreSettings';
import { payrollService } from '../../services/api';
import useServerList from '../../hooks/useServerList';
import { DataTable, ConfirmModal, Button, RowActions, ACTION_ICONS, Input, NumberInput, Select } from '../../components/ui';
import FormModal from '../../components/ui/FormModal';
import { formatCurrency, removeNumberFormatting, getMoneyInputProps } from '../../utils/numberUtils';
import { t } from '../../utils/i18n';

const EMPTY = { full_name: '', phone: '', job_title: '', basic_salary: '', nssf_member: 'yes', tin: '', status: 'yes', hired_on: '' };
const fetchEmployees = async ({ page, limit, search }) => payrollService.employees({ page, limit, search: search || undefined });

export default function Employees() {
  const { can } = useAuth();
  const { showSuccess, showError } = useToast();
  const { lang } = useLanguage();
  const { currentStore } = useStore();
  const { settings } = useStoreSettings();
  const list = useServerList({ fetcher: fetchEmployees });
  const [modal, setModal] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const money = (v) => formatCurrency(Number(v) || 0, settings);
  const moneyInput = getMoneyInputProps(settings);
  const canManage = can('manage_payroll');
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const openCreate = () => { setForm(EMPTY); setModal({ mode: 'create' }); };
  const openEdit = (row) => {
    setForm({
      full_name: row.full_name || '',
      phone: row.phone || '',
      job_title: row.job_title || '',
      basic_salary: String(Number(row.basic_salary) || ''),
      nssf_member: row.nssf_member === false ? 'no' : 'yes',
      tin: row.tin || '',
      status: row.status === false ? 'no' : 'yes',
      hired_on: row.hired_on ? String(row.hired_on).slice(0, 10) : '',
    });
    setModal({ mode: 'edit', id: row.id });
  };

  const save = async () => {
    const basic = removeNumberFormatting(form.basic_salary);
    if (!form.full_name.trim()) { showError(t('employee_name_required', lang)); return; }
    if (basic === '' || basic == null || Number(basic) < 0) { showError(t('salary_required', lang)); return; }
    try {
      setSaving(true);
      const body = {
        full_name: form.full_name.trim(),
        phone: form.phone.trim(),
        job_title: form.job_title.trim(),
        basic_salary: Number(basic),
        nssf_member: form.nssf_member === 'yes',
        tin: form.tin.trim(),
        status: form.status === 'yes',
        hired_on: form.hired_on || null,
      };
      const res = await payrollService.saveEmployee(body, modal.mode === 'edit' ? modal.id : undefined);
      showSuccess(res.message || t(modal.mode === 'edit' ? 'employee_updated' : 'employee_created', lang));
      setModal(null);
      list.reload();
    } catch (err) { showError(err.message); } finally { setSaving(false); }
  };

  const remove = async () => {
    try {
      const res = await payrollService.removeEmployee(confirm.id);
      showSuccess(res.message || t('employee_deleted', lang));
      list.reload();
    } catch (err) { showError(err.message); }
    setConfirm(null);
  };

  const columns = [
    { key: 'full_name', label: t('full_name', lang), render: (row) => <span className="font-medium text-gray-900">{row.full_name}</span> },
    { key: 'job_title', label: t('job_title', lang), render: (row) => row.job_title || '—' },
    { key: 'phone', label: t('phone_number', lang), render: (row) => row.phone || '—' },
    { key: 'basic_salary', label: t('basic_salary', lang), align: 'right', render: (row) => money(row.basic_salary) },
    { key: 'nssf_member', label: t('nssf', lang), render: (row) => t(row.nssf_member === false ? 'no' : 'yes', lang) },
    { key: 'status', label: t('status', lang), render: (row) => t(row.status === false ? 'inactive' : 'active', lang) },
  ];

  return (
    <MainLayout>
      <div className="space-y-4">
        <div className="page-header flex items-center justify-between flex-wrap gap-3">
          <div className="text-left">
            <h1 className="text-xl font-bold text-gray-900">{t('employees', lang)}</h1>
            <p className="text-sm text-gray-500 mt-0.5">{currentStore?.name} · {t('employees_desc', lang)}</p>
          </div>
          {canManage && <Button onClick={openCreate}>{t('add_employee', lang)}</Button>}
        </div>
        <div className="bg-white p-4 rounded shadow"><Input value={list.searchText} onChange={(e) => list.setFilter('search', e.target.value)} placeholder={t('ui_search_placeholder', lang)} aria-label={t('search', lang)} /></div>
        <DataTable columns={columns} data={list.rows} loading={list.loading} emptyMessage={list.hasFilters ? t('ui_nothing_matches', lang) : t('ui_nothing_yet', lang)} pagination={list.pagination} onPageChange={list.setPage}
          renderActions={(row) => <RowActions actions={[
            { label: t('edit', lang), icon: ACTION_ICONS.edit, onClick: () => openEdit(row), hidden: !canManage },
            { label: t('delete', lang), icon: ACTION_ICONS.delete, variant: 'danger', onClick: () => setConfirm({ id: row.id, name: row.full_name }), hidden: !canManage },
          ]} />} />
      </div>
      <FormModal isOpen={!!modal} onClose={() => !saving && setModal(null)} size="lg" title={modal?.mode === 'edit' ? t('edit_employee', lang) : t('add_employee', lang)}>
        {modal && (
          <form onSubmit={(e) => { e.preventDefault(); save(); }} className="space-y-4" noValidate>
            <Input label={t('full_name', lang)} required autoFocus placeholder={t('ph_employee_name', lang)} value={form.full_name} onChange={set('full_name')} />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input label={t('phone_number', lang)} placeholder={t('ph_employee_phone', lang)} value={form.phone} onChange={set('phone')} />
              <Input label={t('job_title', lang)} placeholder={t('ph_job_title', lang)} value={form.job_title} onChange={set('job_title')} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <NumberInput label={t('basic_salary', lang)} required value={form.basic_salary} onChange={set('basic_salary')} {...moneyInput} placeholder={t('ph_salary', lang)} />
              <Input type="date" label={t('hired_on', lang)} placeholder={t('ph_hired_on', lang)} value={form.hired_on} onChange={set('hired_on')} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Input label={t('tin', lang)} placeholder={t('ph_tin', lang)} value={form.tin} onChange={set('tin')} />
              <Select label={t('nssf_member', lang)} value={form.nssf_member} onChange={set('nssf_member')} options={[{ value: 'yes', label: t('yes', lang) }, { value: 'no', label: t('no', lang) }]} />
              <Select label={t('status', lang)} value={form.status} onChange={set('status')} options={[{ value: 'yes', label: t('active', lang) }, { value: 'no', label: t('inactive', lang) }]} />
            </div>
            <div className="flex justify-end gap-3">
              <Button type="submit" loading={saving}>{t('save', lang)}</Button>
              <Button type="button" variant="secondary" onClick={() => setModal(null)}>{t('ui_cancel', lang)}</Button>
            </div>
          </form>
        )}
      </FormModal>
      <ConfirmModal isOpen={!!confirm} variant="danger" title={t('delete', lang)} confirmText={t('delete', lang)} cancelText={t('ui_cancel', lang)} message={t('ui_confirm_delete', lang, { name: confirm?.name })} onClose={() => setConfirm(null)} onConfirm={remove} />
    </MainLayout>
  );
}
