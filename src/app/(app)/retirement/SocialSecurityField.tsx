import { formatUSDWhole } from "@/lib/money";
import { estimateFrom, type EstimateFields } from "@/lib/retirement-plan/ss-estimate";
import { InputField } from "./SettingsFields";

export function SocialSecurityField({
  label,
  fields,
  thisYear,
  onChange,
}: {
  label: string;
  fields: EstimateFields;
  thisYear: number;
  onChange: (value: string) => void;
}) {
  const estimate = estimateFrom(fields, thisYear);
  const isEstimate = estimate !== null && fields.ssMonthlyAtFra.trim() === String(estimate);
  return (
    <div>
      <InputField
        type="money"
        label={label}
        hint={
          isEstimate
            ? "Estimated from the salary, for steady work from 22 to full retirement age. The figure on the SSA statement is better."
            : "From the SSA statement, in today's dollars. Enter 0 to leave it out for now."
        }
        value={fields.ssMonthlyAtFra}
        onChange={onChange}
      />
      {estimate !== null && !isEstimate && (
        <button type="button" className="btn-ghost mt-2 text-xs" onClick={() => onChange(String(estimate))}>
          Use our estimate, {formatUSDWhole(estimate)}
        </button>
      )}
    </div>
  );
}
