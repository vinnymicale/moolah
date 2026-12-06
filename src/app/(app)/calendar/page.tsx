import { requirePageCapability } from "@/lib/household";
import { getAccounts, getCategories } from "@/lib/queries";
import { getCalendarMonth } from "@/lib/calendar";
import { addUTCMonths, isoDay, parseISODay, startOfUTCMonth } from "@/lib/dates";
import { CalendarView } from "./CalendarView";
import { getDemoHouseholdId } from "@/lib/demo-session";
import { userTodayISO } from "@/lib/user-tz";

const DEMO_MODE = process.env.DEMO_MODE === "true";

// Cache the render for an hour. In demo mode these pages serve identical
// public data to everyone, and a crawler hitting them was costing one
// invocation plus a full origin transfer per request - enough to blow the
// free tier. An hour keeps the demo's relative dates fresh. Real households
// are unaffected: requirePageCapability() reads the session, which keeps the
// render per-request so no one is served another household's data.
export const revalidate = 3600;

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ m?: string }>;
}) {
  const { m } = await searchParams;
  const todayISO = await userTodayISO();
  const monthParam = /^\d{4}-\d{2}$/.test(m ?? "") ? `${m}-01` : `${todayISO.slice(0, 7)}-01`;
  const monthFirst = startOfUTCMonth(parseISODay(monthParam));
  const monthISO = isoDay(monthFirst);

  const householdId = DEMO_MODE
    ? (await getDemoHouseholdId() ?? "")
    : (await requirePageCapability("VIEW_CALENDAR")).householdId;

  const [accounts, categories, data] = await Promise.all([
    getAccounts(householdId),
    getCategories(householdId),
    getCalendarMonth(householdId, monthISO, todayISO),
  ]);

  return (
    <div className="stagger mx-auto max-w-6xl">
      <CalendarView
        data={data}
        accounts={accounts}
        categories={categories}
        monthISO={monthISO}
        prevMonthISO={isoDay(addUTCMonths(monthFirst, -1))}
        nextMonthISO={isoDay(addUTCMonths(monthFirst, 1))}
        thisMonthISO={`${todayISO.slice(0, 7)}-01`}
      />
    </div>
  );
}
