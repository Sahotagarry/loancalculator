import { Input } from "./ui/input";
import { Label } from "./ui/label";

export function AgreementNumberField({ value, onChange }: { value?: string; onChange: (value: string) => void }) {
  return <div className="space-y-2">
    <Label htmlFor="agreement-number">Loan/Lease No. (optional)</Label>
    <Input id="agreement-number" value={value ?? ""} maxLength={255}
      onChange={event => onChange(event.target.value)} placeholder="Identifier printed in the lender’s agreement" />
    <p className="text-xs text-muted-foreground">The lender’s agreement number, not the engagement File Reference.</p>
  </div>;
}
