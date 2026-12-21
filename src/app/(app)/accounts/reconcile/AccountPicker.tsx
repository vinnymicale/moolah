"use client";

import { useRouter } from "next/navigation";

export function AccountPicker({
  accounts,
  selectedId,
}: {
  accounts: { id: string; name: string }[];
  selectedId: string;
}) {
  const router = useRouter();
  return (
    <div className="mb-4 max-w-sm">
      <label className="label" htmlFor="reconcile-account">Account</label>
      <select
        id="reconcile-account"
        className="input"
        value={selectedId}
        onChange={(e) => router.push(`/accounts/reconcile?account=${encodeURIComponent(e.target.value)}`)}
      >
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>{a.name}</option>
        ))}
      </select>
    </div>
  );
}
