"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { usePlaidLink, type PlaidLinkOnSuccess } from "react-plaid-link";
import { Link2, Loader2, AlertTriangle, RefreshCw, Trash2, Building2, DownloadCloud, Copy, ListPlus } from "lucide-react";
import { formatUSD } from "@/lib/money";
import { Modal } from "@/components/Modal";
import { useToast } from "@/components/Toast";
import type { PlaidItemDTO } from "@/lib/queries";
import { DedupModal } from "../transactions/DedupModal";
import { useConfirmAction } from "@/lib/useConfirmAction";

// Owns the single usePlaidLink instance for the page. Only mounted when we
// have an active token, so the Plaid script is never embedded more than once.
function ActivePlaidLink({
  token,
  onSuccess,
  onExit,
}: {
  token: string;
  onSuccess: PlaidLinkOnSuccess;
  onExit: () => void;
}) {
  const { open, ready } = usePlaidLink({ token, onSuccess, onExit });
  useEffect(() => {
    if (ready) open();
  }, [ready, open]);
  return null;
}

// ── Connect button + flow ────────────────────────────────────────────────────

export function PlaidConnectButton() {
  const [linkToken, setLinkToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const fetchLinkToken = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/plaid/link-token", { method: "POST" });
      const json = await res.json() as { link_token?: string; error?: string };
      if (!res.ok || !json.link_token) throw new Error(json.error ?? "Failed to create link token");
      setLinkToken(json.link_token);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to initialise Plaid Link");
    } finally {
      setLoading(false);
    }
  }, []);

  // Link can now finish without a public token for flows that don't create an
  // Item. That never happens for a plain bank connect, but the callback type
  // allows it, and posting a null token would fail with a confusing error.
  const onSuccess: PlaidLinkOnSuccess = useCallback(async (publicToken) => {
    if (publicToken === null) {
      setLinkToken(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/plaid/exchange-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ public_token: publicToken }),
      });
      const json = await res.json() as { ok?: boolean; error?: string; institutionName?: string };
      if (!res.ok || !json.ok) throw new Error(json.error ?? "Connection failed");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Connection failed");
    } finally {
      setLoading(false);
      setLinkToken(null);
    }
  }, [router]);

  const onExit = useCallback(() => setLinkToken(null), []);

  return (
    <div>
      {linkToken && <ActivePlaidLink token={linkToken} onSuccess={onSuccess} onExit={onExit} />}
      <button
        onClick={fetchLinkToken}
        disabled={loading}
        className="btn-primary"
      >
        {loading ? <Loader2 size={16} className="animate-spin" /> : <Link2 size={16} />}
        Connect a bank
      </button>
      {error && (
        <p role="alert" className="mt-2 text-sm text-expense">{error}</p>
      )}
    </div>
  );
}

// ── Reconnect button (update mode for an existing item) ──────────────────────

function ReconnectButton({ itemId, disabled, onDone }: { itemId: string; disabled: boolean; onDone: (msg: string) => void }) {
  const [linkToken, setLinkToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const fetchLinkToken = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/plaid/link-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemId }),
      });
      const json = await res.json() as { link_token?: string; error?: string };
      if (!res.ok || !json.link_token) throw new Error(json.error ?? "Failed to create link token");
      setLinkToken(json.link_token);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to initialise Plaid");
    } finally {
      setLoading(false);
    }
  }, [itemId]);

  // In update mode the existing access token stays valid and the public token
  // must NOT be exchanged (that would error and never clear the item's error
  // state). A successful re-auth just needs a fresh sync.
  const onSuccess: PlaidLinkOnSuccess = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/plaid/sync/${itemId}`, { method: "POST" });
      const json = await res.json() as {
        ok?: boolean; error?: string; accounts?: { added?: number };
      };
      if (!res.ok || !json.ok) throw new Error(json.error ?? "Sync after reconnect failed");
      const added = json.accounts?.added ?? 0;
      if (added > 0) onDone(`Added ${added} new account${added === 1 ? "" : "s"}.`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Reconnect failed");
    } finally {
      setLoading(false);
      setLinkToken(null);
    }
  }, [router, itemId, onDone]);

  const onExit = useCallback(() => setLinkToken(null), []);

  return (
    <div>
      {linkToken && <ActivePlaidLink token={linkToken} onSuccess={onSuccess} onExit={onExit} />}
      <button
        onClick={fetchLinkToken}
        disabled={disabled || loading}
        className="btn-ghost h-8 text-xs"
        title="Re-authenticate this bank connection"
      >
        {loading ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />}
        Reconnect
      </button>
      {error && <p role="alert" className="mt-1 text-xs text-expense">{error}</p>}
    </div>
  );
}

// ── Add/remove accounts (update mode with Account Select) ─────────────

// Plain update mode only re-checks credentials - it never re-opens the account
// picker, so an account left out at first link stays invisible no matter how
// many times you reconnect. Account Select is the flow that can authorize it.
function ManageAccountsButton({
  itemId,
  disabled,
  onDone,
}: {
  itemId: string;
  disabled: boolean;
  onDone: (msg: string) => void;
}) {
  const [linkToken, setLinkToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const fetchLinkToken = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/plaid/link-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemId, accountSelection: true }),
      });
      const json = await res.json() as { link_token?: string; error?: string };
      if (!res.ok || !json.link_token) throw new Error(json.error ?? "Failed to create link token");
      setLinkToken(json.link_token);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to initialise Plaid");
    } finally {
      setLoading(false);
    }
  }, [itemId]);

  // Account Select leaves the existing access token valid, so there is nothing
  // to exchange - we just re-read the Item's account list and pick up whatever
  // was newly authorized.
  //
  // Link hands us the accounts the user ticked. /accounts/get can lag a moment
  // behind that selection, so we send the ids along and let the server wait for
  // them rather than trusting whatever the first read happens to return.
  const onSuccess: PlaidLinkOnSuccess = useCallback(async (_publicToken, metadata) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/plaid/refresh-accounts/${itemId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ selectedAccountIds: metadata.accounts.map((a) => a.id) }),
      });
      const json = await res.json() as {
        ok?: boolean; error?: string; added?: number; missing?: number;
      };
      if (!res.ok || !json.ok) throw new Error(json.error ?? "Failed to refresh accounts");
      const added = json.added ?? 0;
      const missing = json.missing ?? 0;
      onDone(
        added > 0
          ? `Added ${added} new account${added === 1 ? "" : "s"}.`
          : missing > 0
            // Plaid said these were selected but never served them to us. Say so
            // plainly instead of blaming the bank for authorizing nothing.
            ? `Your bank is still preparing ${missing} account${missing === 1 ? "" : "s"}. Hit Sync in a minute to finish adding ${missing === 1 ? "it" : "them"}.`
            : "No new accounts were authorized at your bank.",
      );
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to refresh accounts");
    } finally {
      setLoading(false);
      setLinkToken(null);
    }
  }, [router, itemId, onDone]);

  const onExit = useCallback(() => setLinkToken(null), []);

  return (
    <div>
      {linkToken && <ActivePlaidLink token={linkToken} onSuccess={onSuccess} onExit={onExit} />}
      <button
        onClick={fetchLinkToken}
        disabled={disabled || loading}
        className="btn-ghost h-8 text-xs"
        title="Choose which accounts at this bank are shared with Moolah"
      >
        {loading ? <Loader2 size={14} className="animate-spin" /> : <ListPlus size={14} />}
        Add accounts
      </button>
      {error && <p role="alert" className="mt-1 text-xs text-expense">{error}</p>}
    </div>
  );
}

// ── Connected banks list ─────────────────────────────────────────────────────

export function PlaidItemsList({
  items,
  canManageAccounts,
  canSync,
  canDedup,
}: {
  items: PlaidItemDTO[];
  /** MANAGE_ACCOUNTS: add accounts, reconnect, disconnect. */
  canManageAccounts: boolean;
  /** RUN_SYNC: per-bank sync and re-import all. */
  canSync: boolean;
  /** EDIT_TRANSACTIONS: the duplicate finder removes transactions. */
  canDedup: boolean;
}) {
  const router = useRouter();
  const [syncing, setSyncing] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState<PlaidItemDTO | null>(null);
  const [disconnectFailed, setDisconnectFailed] = useState<{ item: PlaidItemDTO; reason: string } | null>(null);
  const [confirmReimport, setConfirmReimport] = useState(false);
  const [reimporting, setReimporting] = useState(false);
  const [dedupOpen, setDedupOpen] = useState(false);
  const [, start] = useTransition();
  const { toast } = useToast();

  const sync = async (itemId: string) => {
    setSyncing(itemId);
    setError(null);
    try {
      const res = await fetch(`/api/plaid/sync/${itemId}`, { method: "POST" });
      const json = await res.json() as { ok?: boolean; error?: string; added?: number; modified?: number; removed?: number };
      if (!res.ok || !json.ok) throw new Error(json.error ?? "Sync failed");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sync failed");
    } finally {
      setSyncing(null);
    }
  };

  // Re-pull full history for every connected bank. Recovers transactions that
  // were deleted locally without creating any new Plaid connection.
  const reimportAll = async () => {
    setConfirmReimport(false);
    setReimporting(true);
    setError(null);
    try {
      const res = await fetch("/api/plaid/reimport-all", { method: "POST" });
      const json = await res.json() as { ok?: boolean; error?: string; added?: number; failed?: number };
      if (!res.ok || !json.ok) throw new Error(json.error ?? "Re-import failed");
      const added = json.added ?? 0;
      toast({
        message: added > 0
          ? `Re-import complete. Restored ${added} transaction${added === 1 ? "" : "s"} that were missing.`
          : "Re-import complete. Everything was already up to date.",
      });
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Re-import failed");
    } finally {
      setReimporting(false);
    }
  };

  const disconnect = async (item: PlaidItemDTO, force = false) => {
    setDisconnecting(item.id);
    setConfirmDisconnect(null);
    setDisconnectFailed(null);
    setError(null);
    try {
      const res = await fetch(`/api/plaid/item/${item.id}${force ? "?force=1" : ""}`, { method: "DELETE" });
      const json = await res.json() as { ok?: boolean; error?: string; canForce?: boolean };
      if (json.canForce) {
        setDisconnectFailed({ item, reason: json.error ?? "Disconnect failed" });
        return;
      }
      if (!res.ok || !json.ok) throw new Error(json.error ?? "Disconnect failed");
      start(() => { router.refresh(); });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Disconnect failed");
    } finally {
      setDisconnecting(null);
    }
  };

  if (items.length === 0) return null;

  return (
    <div className="card mt-6 overflow-hidden">
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        <Building2 size={18} className="text-brand" />
        <h2 className="font-semibold">Connected banks</h2>
        {canDedup && (
          <button
            onClick={() => setDedupOpen(true)}
            className="btn-ghost ml-auto h-8 text-xs"
            title="Find and remove duplicate transactions"
          >
            <Copy size={14} />
            Find duplicates
          </button>
        )}
        {canSync && (
          <button
            onClick={() => setConfirmReimport(true)}
            disabled={reimporting}
            className={`btn-ghost h-8 text-xs${canDedup ? "" : " ml-auto"}`}
            title="Re-pull all transactions from your connected banks"
          >
            {reimporting ? <Loader2 size={14} className="animate-spin" /> : <DownloadCloud size={14} />}
            Re-import all
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="flex items-center gap-2 border-b border-expense/30 bg-expense/5 px-4 py-2 text-sm text-expense">
          <AlertTriangle size={14} aria-hidden /> {error}
        </div>
      )}

      <ul className="divide-y divide-line">
        {items.map((item) => (
          <li key={item.id} className="px-4 py-4">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <p className="font-semibold">{item.institutionName ?? "Bank"}</p>
                <p className="text-xs text-muted">
                  {item.lastSyncedAt
                    ? `Last synced ${new Date(item.lastSyncedAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`
                    : "Not yet synced"}
                </p>
                {item.error && (
                  <p className="mt-0.5 flex items-center gap-1 text-xs text-expense">
                    <AlertTriangle size={11} /> {item.error}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                {canManageAccounts && (
                  <>
                    <ManageAccountsButton
                      itemId={item.id}
                      disabled={syncing === item.id || disconnecting === item.id}
                      onDone={(message) => toast({ message })}
                    />
                    <ReconnectButton
                      itemId={item.id}
                      disabled={syncing === item.id || disconnecting === item.id}
                      onDone={(message) => toast({ message })}
                    />
                  </>
                )}
                {canSync && (
                <button
                  onClick={() => void sync(item.id)}
                  disabled={syncing === item.id}
                  className="btn-ghost h-8 text-xs"
                  title="Pull latest transactions and balances"
                >
                  {syncing === item.id
                    ? <Loader2 size={14} className="animate-spin" />
                    : <RefreshCw size={14} />}
                  Sync
                </button>
                )}
                {canManageAccounts && (
                <button
                  onClick={() => setConfirmDisconnect(item)}
                  disabled={disconnecting === item.id}
                  className="btn-ghost h-8 text-xs text-muted hover:text-expense"
                  aria-label={`Disconnect ${item.institutionName ?? "bank"}`}
                  title="Remove Plaid connection"
                >
                  {disconnecting === item.id
                    ? <Loader2 size={14} className="animate-spin" />
                    : <Trash2 size={14} />}
                </button>
                )}
              </div>
            </div>

            <ul className="grid gap-2 sm:grid-cols-2">
              {item.linkedAccounts.map((acct) => (
                <li key={acct.id} className="rounded-lg border border-line px-3 py-2">
                  <div className="flex items-center justify-between">
                    <span className="truncate text-sm font-medium">
                      {acct.name}
                      {acct.mask ? <span className="ml-1 text-xs text-muted">·· {acct.mask}</span> : null}
                    </span>
                    <span className="shrink-0 money text-sm font-semibold">
                      {acct.currentBalance !== null ? formatUSD(acct.currentBalance) : "-"}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-muted capitalize">
                    {acct.plaidSubtype ?? acct.plaidType}
                    {acct.availableBalance !== null && acct.availableBalance !== acct.currentBalance
                      ? ` · ${formatUSD(acct.availableBalance)} available`
                      : ""}
                  </p>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>

      {confirmReimport && (
        <Modal open onClose={() => setConfirmReimport(false)} title="Re-import all transactions?" widthClass="max-w-sm">
          <div className="space-y-4">
            <p className="text-sm text-muted">
              This re-pulls the full history from every connected bank using the
              links you already have - it won&apos;t add a new connection. Existing
              transactions are matched and updated in place, so nothing is
              duplicated. Anything that was deleted but still exists at your bank
              comes back.
            </p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setConfirmReimport(false)} className="btn-ghost">Cancel</button>
              <button onClick={() => void reimportAll()} className="btn-primary">
                Re-import all
              </button>
            </div>
          </div>
        </Modal>
      )}

      {dedupOpen && (
        <DedupModal
          onClose={() => setDedupOpen(false)}
          onChanged={() => router.refresh()}
        />
      )}

      {disconnectFailed && (
        <Modal open onClose={() => setDisconnectFailed(null)} title="Plaid didn't disconnect" widthClass="max-w-sm">
          <div className="space-y-4">
            <p className="text-sm text-muted">
              {disconnectFailed.reason} The connection is still active. You can try again later, or remove it from
              Moolah now, in which case Plaid may keep access to{" "}
              <strong>{disconnectFailed.item.institutionName ?? "this bank"}</strong> until you revoke it with the bank
              or in your Plaid dashboard.
            </p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setDisconnectFailed(null)} className="btn-ghost">Keep it</button>
              <button onClick={() => void disconnect(disconnectFailed.item, true)} className="btn-danger">
                Remove anyway
              </button>
            </div>
          </div>
        </Modal>
      )}

      {confirmDisconnect && (
        <Modal open onClose={() => setConfirmDisconnect(null)} title="Disconnect bank?" widthClass="max-w-sm">
          <div className="space-y-4">
            <p className="text-sm text-muted">
              This removes the Plaid connection to <strong>{confirmDisconnect.institutionName ?? "this bank"}</strong>. Your existing accounts and transactions are kept - only the live sync link is removed.
            </p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setConfirmDisconnect(null)} className="btn-ghost">Cancel</button>
              <button onClick={() => void disconnect(confirmDisconnect)} className="btn-danger">
                Disconnect
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
