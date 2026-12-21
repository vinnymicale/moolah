import Link from "next/link";

const TABS = [
  { key: "accounts", label: "Accounts", href: "/accounts" },
  { key: "rewards", label: "Card Rewards", href: "/accounts/rewards" },
  { key: "offers", label: "Offers", href: "/accounts/offers" },
  { key: "reconcile", label: "Reconcile", href: "/accounts/reconcile" },
] as const;

export function AccountsTabs({ active }: { active: (typeof TABS)[number]["key"] }) {
  return (
    <nav className="mb-5 inline-flex max-w-full overflow-x-auto rounded-full border border-line bg-surface p-1 text-sm">
      {TABS.map((tab) => {
        const isActive = tab.key === active;
        return (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={isActive ? "page" : undefined}
            className={`shrink-0 rounded-full px-2 py-1.5 sm:px-3.5 font-medium transition-colors ${
              isActive ? "bg-surface2 text-text" : "text-muted hover:text-text"
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
