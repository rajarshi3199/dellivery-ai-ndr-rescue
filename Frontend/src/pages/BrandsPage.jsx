import { useCallback, useEffect, useState } from 'react';
import { Lock, Plus, Save } from 'lucide-react';
import { createBrandConfig, getBrands, saveBrandConfig } from '../services/platformApi.js';
import { extractApiError } from '../services/apiClient.js';
import { useAuth } from '../context/AuthContext.jsx';
import { formatIST, formatLanguageLabel } from '../utils/formatTime.js';
import { isValidBrandKey, normalizeBrandKey } from '../utils/brandKey.js';

const EMPTY_FORM = {
  brandKey: '',
  brandName: '',
  defaultLanguage: 'en',
  reminderDelayMinutes: 30,
  escalationDelayMinutes: 60,
  allowPrepaidSwitch: true,
  allowRtoConfirmation: true,
  supportContact: '',
};

export default function BrandsPage() {
  const { promptSignIn } = useAuth();
  const [brands, setBrands] = useState([]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await getBrands();
      setBrands(res.data || []);
      setError('');
    } catch (err) {
      if (err?.response?.status === 401) promptSignIn('Sign in to view brand settings.', err);
      setError(extractApiError(err));
    } finally {
      setLoading(false);
    }
  }, [promptSignIn]);

  useEffect(() => {
    load();
  }, [load]);

  const handleSave = async (e) => {
    e.preventDefault();
    const isEditing = Boolean(form.brandKey);
    const key = isEditing ? form.brandKey : normalizeBrandKey(form.brandName);
    if (!isValidBrandKey(key)) {
      setError('Brand Name must contain at least one letter or number to generate a valid key.');
      return;
    }

    const reminderDelay = Number(form.reminderDelayMinutes);
    const escalationDelay = Number(form.escalationDelayMinutes);
    if (escalationDelay < reminderDelay) {
      setError('Escalation Delay must be greater than or equal to Reminder Delay.');
      return;
    }

    const payload = {
      brandName: form.brandName.trim(),
      defaultLanguage: form.defaultLanguage,
      reminderDelayMinutes: reminderDelay,
      escalationDelayMinutes: escalationDelay,
      allowPrepaidSwitch: Boolean(form.allowPrepaidSwitch),
      allowRtoConfirmation: Boolean(form.allowRtoConfirmation),
      supportContact: form.supportContact.trim(),
    };

    setSaving(true);
    setNotice('');
    setError('');
    try {
      if (isEditing) {
        await saveBrandConfig(key, payload);
        setNotice(`Updated configuration for "${payload.brandName}".`);
      } else {
        await createBrandConfig({ brandKey: key, ...payload });
        setNotice(`Created configuration for "${payload.brandName}".`);
      }
      setForm(EMPTY_FORM);
      await load();
    } catch (err) {
      if (err?.response?.status === 401) promptSignIn('Sign in as operator/admin to update brands.', err);
      setError(extractApiError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      <section className="space-y-4 lg:col-span-7">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="text-base font-semibold text-slate-900">Configured Brands</h2>
          <p className="mt-1 text-xs text-slate-500">
            Stored directly in MongoDB. No-promise commercial guardrails are policy-locked across every brand.
          </p>

          {loading ? (
            <p className="py-8 text-center text-sm text-slate-400">Loading brand configurations...</p>
          ) : brands.length === 0 ? (
            <div className="mt-4 rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
              No brand configurations saved yet. Use the form to add your first brand policy.
            </div>
          ) : (
            <div className="mt-4 divide-y divide-slate-100">
              {brands.map((b) => (
                <div key={b.brandKey} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">
                      {b.brandName}{' '}
                      <span className="font-mono text-[11px] font-normal text-slate-400">({b.brandKey})</span>
                    </p>
                    <p className="text-xs text-slate-500">
                      Default: {formatLanguageLabel(b.defaultLanguage)} · Reminder: {b.reminderDelayMinutes}m · Escalate: {b.escalationDelayMinutes}m
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      Prepaid: {b.allowPrepaidSwitch ? 'Allowed' : 'Disabled'} · RTO: {b.allowRtoConfirmation ? 'Allowed' : 'Disabled'}
                      {b.supportContact ? ` · Support: ${b.supportContact}` : ''}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      Updated {formatIST(b.updatedAt)} by {b.updatedBy}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700">
                      <Lock className="h-3 w-3" />
                      No-Promise ON
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setForm({
                          brandKey: b.brandKey,
                          brandName: b.brandName,
                          defaultLanguage: b.defaultLanguage,
                          reminderDelayMinutes: b.reminderDelayMinutes,
                          escalationDelayMinutes: b.escalationDelayMinutes,
                          allowPrepaidSwitch: b.allowPrepaidSwitch,
                          allowRtoConfirmation: b.allowRtoConfirmation,
                          supportContact: b.supportContact || '',
                        })
                      }
                      className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Edit
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="lg:col-span-5">
        <form
          onSubmit={handleSave}
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <div className="flex items-center gap-2">
            <Plus className="h-4 w-4 text-teal-600" />
            <h2 className="text-base font-semibold text-slate-900">
              {form.brandKey ? 'Edit Brand Policy' : 'Add Brand Policy'}
            </h2>
          </div>

          {notice && (
            <div className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-800">
              {notice}
            </div>
          )}
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700">Brand Name</label>
            <input
              type="text"
              required
              value={form.brandName}
              onChange={(e) => setForm((f) => ({ ...f, brandName: e.target.value }))}
              placeholder="e.g. Wakefit"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
            />
            {form.brandName.trim() && (
              <p className="mt-1 text-[11px] text-slate-500">
                Key:{' '}
                <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-slate-700">
                  {form.brandKey || normalizeBrandKey(form.brandName) || '(invalid)'}
                </code>
              </p>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">Default Outreach Language</label>
            <select
              value={form.defaultLanguage}
              onChange={(e) => setForm((f) => ({ ...f, defaultLanguage: e.target.value }))}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
            >
              <option value="en">English</option>
              <option value="hi">Hindi</option>
              <option value="hinglish">Hinglish</option>
              <option value="ta">Tamil</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">Reminder Delay (min)</label>
              <input
                type="number"
                min={5}
                max={240}
                value={form.reminderDelayMinutes}
                onChange={(e) => setForm((f) => ({ ...f, reminderDelayMinutes: e.target.value }))}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Escalation Delay (min)</label>
              <input
                type="number"
                min={10}
                max={480}
                value={form.escalationDelayMinutes}
                onChange={(e) => setForm((f) => ({ ...f, escalationDelayMinutes: e.target.value }))}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-2 pt-1 text-xs text-slate-700">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.allowPrepaidSwitch}
                onChange={(e) => setForm((f) => ({ ...f, allowPrepaidSwitch: e.target.checked }))}
                className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
              />
              Allow COD-to-Prepaid switch proposals
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.allowRtoConfirmation}
                onChange={(e) => setForm((f) => ({ ...f, allowRtoConfirmation: e.target.checked }))}
                className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
              />
              Allow customer-confirmed RTO initiation
            </label>
            <div className="flex items-center gap-2 text-emerald-700">
              <Lock className="h-3.5 w-3.5" />
              No discounts/refunds/free-delivery guardrail (locked ON)
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">Support Contact (optional)</label>
            <input
              type="text"
              value={form.supportContact}
              onChange={(e) => setForm((f) => ({ ...f, supportContact: e.target.value }))}
              placeholder="e.g. ops-desk@dellivery.example"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            {form.brandKey && (
              <button
                type="button"
                onClick={() => setForm(EMPTY_FORM)}
                className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {saving ? 'Saving...' : 'Save Policy'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
