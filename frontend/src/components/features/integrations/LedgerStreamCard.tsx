import { useState, useEffect, useCallback } from 'react';
import { Activity, AlertCircle, Check, Plug, RefreshCw, Send, ShieldCheck, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/EmptyState';
import { useToast } from '@/lib/toast';
import { cn } from '@/lib/cn';
import {
  ledgerStreamApi,
  type ErpLedgerEventType,
  type ErpLedgerStreamPublicConfig,
  type ErpStreamOutboxRecord,
  type StreamDeliveryStatus,
} from '@/services/ledgerStream.service';

const STATUS_BADGE: Record<StreamDeliveryStatus, { label: string; cls: string }> = {
  processed: { label: 'PROCESSED', cls: 'text-status-ok bg-status-ok/10' },
  duplicate_ignored: { label: 'DUPLICATE OK', cls: 'text-status-info bg-status-info/10' },
  needs_review: { label: 'NEEDS REVIEW', cls: 'text-status-warning bg-status-warning/10' },
  queued: { label: 'QUEUED', cls: 'text-status-warning bg-status-warning/10' },
  sending: { label: 'SENDING', cls: 'text-accent-blue bg-accent-blue/15' },
  failed: { label: 'FAILED', cls: 'text-status-error bg-status-error/10' },
};

function formatIdr(amount: number): string {
  return `Rp ${Math.round(amount).toLocaleString('id-ID')}`;
}

export function LedgerStreamCard() {
  const [config, setConfig] = useState<ErpLedgerStreamPublicConfig | null>(null);
  const [outbox, setOutbox] = useState<ErpStreamOutboxRecord[]>([]);
  const [secretInput, setSecretInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const [pinging, setPinging] = useState(false);
  const [pingResult, setPingResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [dispatching, setDispatching] = useState<string | null>(null);
  const toast = useToast();

  const loadState = useCallback(async () => {
    try {
      const res = await ledgerStreamApi.getState();
      setConfig(res.data.config);
      setOutbox(res.data.outbox);
      setLoadError(null);
    } catch {
      setLoadError('Failed to load Legacya Ledger stream configuration.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!config) return;
    setSaving(true);
    setSavedOk(false);
    try {
      const res = await ledgerStreamApi.updateConfig({
        enabled: config.enabled,
        ledgerUrl: config.ledgerUrl,
        tenantId: config.tenantId,
        idrMultiplier: config.idrMultiplier,
        ppnRate: config.ppnRate,
        ...(secretInput.trim() ? { signingSecret: secretInput.trim() } : {}),
      });
      setConfig(res.data.config);
      setOutbox(res.data.outbox);
      setSecretInput('');
      setSavedOk(true);
      toast.success('Ledger stream settings saved');
      setTimeout(() => setSavedOk(false), 3000);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ??
        'Failed to update stream configuration (ADMIN role required).';
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  }

  async function handlePing() {
    setPinging(true);
    setPingResult(null);
    try {
      const res = await ledgerStreamApi.pingHealth();
      setPingResult({ ok: res.data.ok, message: res.data.message });
    } catch {
      setPingResult({ ok: false, message: 'Failed to reach stream health endpoint.' });
    } finally {
      setPinging(false);
    }
  }

  async function handleSendTest(eventType: ErpLedgerEventType) {
    setDispatching(eventType);
    try {
      const res = await ledgerStreamApi.sendTest(eventType);
      setOutbox(res.data.outbox);
      if (res.data.record.status === 'processed' || res.data.record.status === 'needs_review') {
        toast.success(`Streamed ${eventType} (${res.data.record.status})`);
      } else {
        toast.error(res.data.record.errorMessage ?? `Event status: ${res.data.record.status}`);
      }
    } catch {
      toast.error(`Failed to send ${eventType} test event.`);
    } finally {
      setDispatching(null);
    }
  }

  async function handleRetry(id?: string) {
    setDispatching(id ?? 'retry-all');
    try {
      const res = await ledgerStreamApi.retry(id);
      setOutbox(res.data.outbox);
      toast.success('Outbox retry completed');
    } catch {
      toast.error('Failed to retry pending stream events.');
    } finally {
      setDispatching(null);
    }
  }

  async function handleClearDelivered() {
    setDispatching('clear');
    try {
      const res = await ledgerStreamApi.clearDelivered();
      setOutbox(res.data.outbox);
    } catch {
      toast.error('Failed to clear delivered stream records.');
    } finally {
      setDispatching(null);
    }
  }

  if (loading) {
    return (
      <div className="rounded border border-stroke bg-surface-card px-5 py-4 max-w-3xl">
        <span className="text-sm text-ink-muted">Loading Legacya Ledger stream status...</span>
      </div>
    );
  }

  if (loadError || !config) {
    return (
      <div className="rounded border border-stroke bg-surface-card px-5 py-4 max-w-3xl flex items-center justify-between gap-3">
        <span className="text-sm text-status-error">{loadError ?? 'Stream state unavailable.'}</span>
        <Button variant="secondary" size="sm" onClick={() => void loadState()}>
          Retry
        </Button>
      </div>
    );
  }

  const pendingCount = outbox.filter((r) => r.status === 'queued' || r.status === 'failed').length;

  return (
    <div className="flex flex-col gap-4 max-w-3xl">
      <form
        onSubmit={handleSaveConfig}
        className="rounded border border-stroke bg-surface-card divide-y divide-stroke"
      >
        <div className="px-5 py-4 flex items-start justify-between gap-4 flex-wrap">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 rounded bg-accent-blue/15 p-2 text-accent-blue">
              <Plug className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-xs font-semibold text-ink uppercase tracking-wider">
                  Legacya Ledger Event Stream
                </h2>
                <span
                  className={cn(
                    'rounded px-1.5 py-0.5 text-2xs font-semibold',
                    config.enabled
                      ? 'text-status-ok bg-status-ok/10'
                      : 'text-ink-muted bg-surface-hover'
                  )}
                >
                  {config.enabled ? 'ACTIVE' : 'DISABLED'}
                </span>
              </div>
              <p className="mt-1 text-xs text-ink-muted">
                Emits HMAC-SHA256 signed <span className="sku">po.received</span> and{' '}
                <span className="sku">inventory.cogs_posted</span> events to Legacya Ledger.
              </p>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-ink cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.enabled}
              onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
              className="rounded border-stroke"
            />
            Enable Producer
          </label>
        </div>

        <div className="px-5 py-4 grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <span className="label-caps text-ink-muted">Ledger Base URL</span>
            <Input
              value={config.ledgerUrl}
              onChange={(e) => setConfig({ ...config, ledgerUrl: e.target.value })}
              placeholder="http://127.0.0.1:8000"
              disabled={saving}
            />
          </div>

          <div className="flex flex-col gap-1">
            <span className="label-caps text-ink-muted">Workspace Tenant ID</span>
            <Input
              value={config.tenantId}
              onChange={(e) => setConfig({ ...config, tenantId: e.target.value })}
              placeholder="01JEX..."
              disabled={saving}
              className="font-mono"
            />
          </div>

          <div className="flex flex-col gap-1">
            <span className="label-caps text-ink-muted">IDR Cost Multiplier</span>
            <Input
              type="number"
              min={1}
              max={100000}
              value={config.idrMultiplier}
              onChange={(e) =>
                setConfig({ ...config, idrMultiplier: Math.max(1, Number(e.target.value) || 1) })
              }
              disabled={saving}
              className="tabular-nums"
            />
            <span className="text-2xs text-ink-muted">
              16000 converts USD unitCost to integer IDR; use 1 when unitCost is already IDR.
            </span>
          </div>

          <div className="flex flex-col gap-1">
            <span className="label-caps text-ink-muted">PO Input PPN Rate (0 to 1)</span>
            <Input
              type="number"
              step="0.01"
              min={0}
              max={1}
              value={config.ppnRate}
              onChange={(e) =>
                setConfig({
                  ...config,
                  ppnRate: Math.min(1, Math.max(0, Number(e.target.value) || 0)),
                })
              }
              disabled={saving}
              className="tabular-nums"
            />
            <span className="text-2xs text-ink-muted">
              Default 0.11 maps 11% PPN Masukan (COA 1105) on PO receipts.
            </span>
          </div>

          <div className="flex flex-col gap-1 md:col-span-2">
            <div className="flex items-center justify-between">
              <span className="label-caps text-ink-muted">HMAC Signing Secret (mini-erp)</span>
              {config.hasSecret && config.secretHint && (
                <span className="sku text-2xs text-status-ok">Loaded: {config.secretHint}</span>
              )}
            </div>
            <Input
              type="password"
              value={secretInput}
              onChange={(e) => setSecretInput(e.target.value)}
              placeholder={
                config.hasSecret
                  ? 'Leave blank to keep active secret, or paste new lgs_... secret to rotate'
                  : 'Paste lgs_... secret from Legacya Ledger > Settings > Stream Sources'
              }
              disabled={saving}
            />
          </div>
        </div>

        <div className="px-5 py-3 bg-surface-base flex items-start gap-2 text-xs text-ink-muted">
          <ShieldCheck className="h-4 w-4 text-accent-blue shrink-0 mt-0.5" />
          <span>
            Requests sign <span className="sku">timestamp.raw_body</span> with HMAC-SHA256 (
            <span className="sku">X-Legacya-Source: mini-erp</span>). Secrets stay in server or
            session memory and are never exposed in GET responses.
          </span>
        </div>

        {pingResult && (
          <div
            className={cn(
              'px-5 py-2.5 flex items-center gap-2 text-xs',
              pingResult.ok
                ? 'bg-status-ok/10 text-status-ok'
                : 'bg-status-error/10 text-status-error'
            )}
          >
            {pingResult.ok ? (
              <Check className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            )}
            <span>{pingResult.message}</span>
          </div>
        )}

        <div className="px-5 py-3 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <Button type="submit" disabled={saving}>
              {saving ? 'Saving...' : 'Save Stream Config'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={pinging}
              onClick={() => void handlePing()}
            >
              <Activity className="h-3.5 w-3.5 mr-1.5" />
              {pinging ? 'Pinging...' : 'Ping Ledger'}
            </Button>
            {savedOk && (
              <span className="flex items-center gap-1 text-xs text-status-ok">
                <Check className="h-3.5 w-3.5" />
                Saved
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={dispatching !== null}
              onClick={() => void handleSendTest('po.received')}
            >
              <Send className="h-3.5 w-3.5 mr-1.5" />
              {dispatching === 'po.received' ? 'Sending...' : 'Test PO Receipt'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={dispatching !== null}
              onClick={() => void handleSendTest('inventory.cogs_posted')}
            >
              <Send className="h-3.5 w-3.5 mr-1.5" />
              {dispatching === 'inventory.cogs_posted' ? 'Sending...' : 'Test COGS Issue'}
            </Button>
          </div>
        </div>
      </form>

      <div className="rounded border border-stroke bg-surface-card overflow-hidden">
        <div className="border-b border-stroke bg-surface-sidebar px-4 py-2.5 flex items-center justify-between gap-2 flex-wrap">
          <div>
            <span className="label-caps">Stream Outbox</span>
            <span className="ml-2 text-xs text-ink-muted tabular-nums">
              {outbox.length} events | {pendingCount} pending
            </span>
          </div>
          <div className="flex items-center gap-2">
            {pendingCount > 0 && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={dispatching !== null}
                onClick={() => void handleRetry()}
              >
                <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                Retry Pending ({pendingCount})
              </Button>
            )}
            {outbox.length > pendingCount && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={dispatching !== null}
                onClick={() => void handleClearDelivered()}
              >
                <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                Clear Delivered
              </Button>
            )}
          </div>
        </div>

        {outbox.length === 0 ? (
          <EmptyState
            icon={Plug}
            title="No inventory stream events recorded"
            subtitle="Receive a Purchase Order, record an Issue movement, or trigger a test event above."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-stroke bg-surface-sidebar">
                  <th className="px-4 py-2 text-left label-caps">Event</th>
                  <th className="px-4 py-2 text-left label-caps">Idempotency Key</th>
                  <th className="px-4 py-2 text-right label-caps">Total (IDR)</th>
                  <th className="px-4 py-2 text-left label-caps">Status</th>
                  <th className="px-4 py-2 text-left label-caps">Journal ID</th>
                  <th className="px-4 py-2 text-right label-caps">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stroke">
                {outbox.map((rec) => {
                  const badge = STATUS_BADGE[rec.status];
                  return (
                    <tr key={rec.id} className="hover:bg-surface-hover transition-colors duration-fast">
                      <td className="px-4 py-2">
                        <div className="sku text-ink">{rec.envelope.event_type}</div>
                        <div className="text-2xs text-ink-muted tabular-nums">
                          {rec.envelope.payload.external_ref}
                        </div>
                      </td>
                      <td className="px-4 py-2">
                        <span className="sku text-2xs text-ink-dim">
                          {rec.envelope.idempotency_key}
                        </span>
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums text-ink font-medium">
                        {formatIdr(rec.envelope.payload.total)}
                      </td>
                      <td className="px-4 py-2">
                        <span
                          className={cn(
                            'rounded px-1.5 py-0.5 text-2xs font-semibold',
                            badge.cls
                          )}
                        >
                          {badge.label}
                        </span>
                        {rec.errorMessage && (
                          <p
                            className="mt-0.5 text-2xs text-status-error max-w-[200px] truncate"
                            title={rec.errorMessage}
                          >
                            {rec.errorMessage}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-2">
                        <span className="sku text-2xs text-ink-muted">
                          {rec.journalEntryId ?? '-'}
                        </span>
                      </td>
                      <td className="px-4 py-2 text-right">
                        {(rec.status === 'queued' || rec.status === 'failed') && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={dispatching !== null}
                            onClick={() => void handleRetry(rec.id)}
                          >
                            Retry
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
