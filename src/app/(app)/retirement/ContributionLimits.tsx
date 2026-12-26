import { formatUSDWhole } from "@/lib/money";
import { CapBar } from "@/components/ui-bits";
import type { LimitUsage, MatchResult } from "@/lib/contribution-limits";
import type { PersonDetails, RetirementAccountDTO, YtdContributionDTO } from "@/lib/queries/retirement";
import { YtdContributionForm } from "./YtdContributionForm";
import { TaxYearPicker } from "./TaxYearPicker";

/**
 * A deferral rate, shown to one decimal only when it has one. Both the current
 * rate and the target run through this so a genuine gap never renders as "6.0%
 * of salary, but it takes 6%".
 */
function formatPercent(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function describeFormula(match: MatchResult): string {
  if (match.tiers.length === 1) {
    const [tier] = match.tiers;
    return `${tier.matchPercent}% match on the first ${tier.upToPercentOfSalary}% of salary you defer`;
  }
  let floor = 0;
  const parts = match.tiers.map((tier) => {
    const part = `${tier.matchPercent}% on the next ${tier.upToPercentOfSalary}% (${floor}-${floor + tier.upToPercentOfSalary}% of salary)`;
    floor += tier.upToPercentOfSalary;
    return part;
  });
  return parts.join(", then ");
}

function LimitBar({ usage }: { usage: LimitUsage }) {
  return <CapBar label={usage.label} used={usage.used} limit={usage.limit} />;
}

function MatchShortfall({ accountName, match }: { accountName: string | null; match: MatchResult }) {
  return (
    <div className="mt-4 rounded-lg border border-expense/30 bg-expense/10 px-3 py-2">
      <p className="text-sm text-expense">
        You&apos;re on pace to leave {formatUSDWhole(match.forfeited)} of employer match unclaimed this
        year{accountName && ` in ${accountName}`}.
      </p>
      <p className="mt-2 text-xs text-muted">
        Your employer&apos;s formula: {describeFormula(match)}. You&apos;re deferring{" "}
        {formatPercent(match.currentDeferralPercent)}% of salary, but it takes{" "}
        {formatPercent(match.deferralPercentToMaxMatch)}% to capture the full{" "}
        {formatUSDWhole(match.maxAnnualMatch)} - so you&apos;re on pace for only{" "}
        {formatUSDWhole(match.projectedMatch)} ({Math.floor(match.capturedPercent)}%).
      </p>
      <p className="mt-2 text-xs text-muted">
        Raise your payroll deferral to at least {formatPercent(match.deferralPercentToMaxMatch)}% of
        salary to stop leaving this on the table. Matching dollars don&apos;t count toward your employee
        limit above, though they do count toward total additions.
      </p>
    </div>
  );
}

function PersonLimits({ person, showName }: { person: PersonDetails; showName: boolean }) {
  const { limits, matches } = person;
  return (
    <section>
      {showName && <h3 className="mb-2 text-sm font-medium">{person.name}</h3>}
      <div className="space-y-4">
        <LimitBar usage={limits.electiveDeferral} />
        {limits.deferral457 && <LimitBar usage={limits.deferral457} />}
        {limits.simple && <LimitBar usage={limits.simple} />}
        <LimitBar usage={limits.totalAdditions} />
        <div>
          <LimitBar usage={limits.ira} />
          <p className="mt-1 text-xs text-muted">
            You can contribute to an IRA for {limits.year} until the tax filing deadline in April{" "}
            {limits.year + 1}. When you log one, mark it as counting toward {limits.year} and it
            lands in this bar.
          </p>
        </div>
        {limits.hsa && <LimitBar usage={limits.hsa} />}
      </div>

      {matches
        .filter((m) => m.result.forfeitureIsMaterial)
        .map((m) => (
          <MatchShortfall
            key={m.accountId}
            accountName={matches.length > 1 ? m.accountName : null}
            match={m.result}
          />
        ))}
    </section>
  );
}

export function ContributionLimits({
  people,
  taxYear,
  accounts,
  ytdContributions,
  availableTaxYears,
  canManage,
}: {
  people: PersonDetails[];
  taxYear: number;
  accounts: RetirementAccountDTO[];
  ytdContributions: YtdContributionDTO[];
  availableTaxYears: number[];
  canManage: boolean;
}) {
  return (
    <div className="card mb-5 p-4">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Contribution limits ({taxYear})</h2>
        <TaxYearPicker year={taxYear} years={availableTaxYears} />
      </div>
      <p className="mb-3 text-xs text-muted">
        Counts what you put in between January 1 and December 31, {taxYear}. IRAs get a longer
        window - see below.
      </p>
      <div className="space-y-6">
        {people.map((p) => (
          <PersonLimits key={p.personId} person={p} showName={people.length > 1} />
        ))}
      </div>

      {people.some((p) => p.limits.isFallbackYear) && (
        <p className="mt-3 text-xs text-muted">
          The app has no IRS limits for this year, so these are the nearest year&apos;s figures.
        </p>
      )}

      <YtdContributionForm
        // A fresh form for each year, so one year's totals can't be saved under another.
        key={taxYear}
        accounts={accounts}
        ytdContributions={ytdContributions}
        year={taxYear}
        usesYtdOverride={people.some((p) => p.limits.usesYtdOverride)}
        canManage={canManage}
      />
    </div>
  );
}
