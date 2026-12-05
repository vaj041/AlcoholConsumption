import { useState } from 'react';
import axios from 'axios';
import api from '../services/api';
import { useDrinksStore } from '../store/drinksStore';
import { tr } from '../i18n/tr';
import Button from './Button';

type Preview = {
  drinks: { create: number; skip: number };
  entries: { create: number; skip: number };
  conflicts: number;
};
type PreviewResponse = { preview: Preview; token: string };

export default function DataTransfer() {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fetchDrinks = useDrinksStore((state) => state.fetchDrinks);

  const showError = async (err: unknown) => {
    let data: unknown = axios.isAxiosError(err) ? err.response?.data : null;
    if (data instanceof Blob) {
      try { data = JSON.parse(await data.text()) as unknown; } catch { data = null; }
    }
    const detail = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string' ? data.error : '';
    const location = /^(Metadata|Drinks|Entries) row (\d+):/.exec(detail);
    let message = tr.dataTransfer.failed();
    if (/4 MB|too large/i.test(detail)) message = tr.dataTransfer.tooLarge();
    else if (/10000 row/i.test(detail)) message = tr.dataTransfer.tooManyRows();
    else if (/formula/i.test(detail)) message = tr.dataTransfer.formula();
    else if (/duplicate exportId/i.test(detail)) message = tr.dataTransfer.duplicate();
    else if (/missing drink reference/i.test(detail)) message = tr.dataTransfer.missingDrink();
    else if (/missing value/i.test(detail)) message = tr.dataTransfer.missingValue();
    else if (/invalid|unsupported|unknown|missing|DTD|UTF-8|nesting/i.test(detail)) message = tr.dataTransfer.invalidFile();
    if (location) message = tr.dataTransfer.atRow(location[1], location[2], message);
    setError(message);
  };
  const download = async () => {
    setBusy(true); setError(null); setNotice(null);
    try {
      const response = await api.get<Blob>('/data/export', { responseType: 'blob' });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = `alcohol-consumption-${new Date().toISOString().slice(0, 10)}.xml`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) { await showError(err); }
    finally { setBusy(false); }
  };
  const runPreview = async () => {
    if (!file) return;
    setBusy(true); setError(null); setNotice(null); setPreview(null);
    try {
      if (file.size > 4 * 1024 * 1024) { setError(tr.dataTransfer.tooLarge()); return; }
      const response = await api.post<PreviewResponse>('/data/import/preview', file, { headers: { 'Content-Type': 'application/xml' } });
      setPreview(response.data);
    } catch (err) { await showError(err); }
    finally { setBusy(false); }
  };
  const confirm = async () => {
    if (!file || !preview) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const response = await api.post<{ preview: Preview }>('/data/import', file, {
        headers: { 'Content-Type': 'application/xml', 'X-Import-Preview': preview.token },
      });
      setPreview(null);
      setNotice(tr.dataTransfer.completed(response.data.preview.drinks.create, response.data.preview.drinks.skip,
        response.data.preview.entries.create, response.data.preview.entries.skip));
      await fetchDrinks();
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 409 && err.response.data?.changed) {
        setPreview(err.response.data as PreviewResponse);
        setNotice(tr.dataTransfer.changed());
      } else {
        setPreview(null);
        await showError(err);
      }
    } finally { setBusy(false); }
  };

  return (
    <div className="card bg-base-100 shadow-xl">
      <div className="card-body">
        <h2 className="card-title">{tr.dataTransfer.title()}</h2>
        <p>{tr.dataTransfer.privacy()}</p>
        <p className="text-sm">{tr.dataTransfer.instructions()}</p>
        <p className="text-sm">{tr.dataTransfer.limits()}</p>
        {error && <div role="alert" className="alert alert-error">{error}</div>}
        {notice && <div role="status" className="alert alert-info">{notice}</div>}
        <div><Button type="button" disabled={busy} onClick={download}>{tr.dataTransfer.export()}</Button></div>
        <label htmlFor="data-import-file">{tr.dataTransfer.selectFile()}</label>
        <input id="data-import-file" type="file" accept=".xml,application/xml,text/xml" disabled={busy}
          className="file-input file-input-bordered w-full max-w-xl"
          onChange={(event) => { setFile(event.target.files?.[0] ?? null); setPreview(null); setError(null); setNotice(null); }} />
        <div><Button type="button" disabled={busy || !file} onClick={runPreview}>{tr.dataTransfer.preview()}</Button></div>
        {preview && <div className="space-y-2">
          <p>{tr.dataTransfer.drinkCounts(preview.preview.drinks.create, preview.preview.drinks.skip)}</p>
          <p>{tr.dataTransfer.entryCounts(preview.preview.entries.create, preview.preview.entries.skip)}</p>
          <p>{tr.dataTransfer.conflicts(preview.preview.conflicts)}</p>
          <Button type="button" disabled={busy} onClick={confirm}>{tr.dataTransfer.confirm()}</Button>
        </div>}
      </div>
    </div>
  );
}
