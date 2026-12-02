import { Input } from "./ui/input";
import { Label } from "./ui/label";

export function FileReferenceField({ value, onChange }: {
  value?: string;
  onChange: (value: string) => void;
}) {
  return <div className="space-y-2">
    <Label htmlFor="file-reference">File Reference (optional)</Label>
    <Input id="file-reference" value={value ?? ""} maxLength={255}
      onChange={event => onChange(event.target.value)} placeholder="e.g. LL.203 or KK.303-1"
      aria-describedby="file-reference-help" />
    <p id="file-reference-help" className="text-xs text-muted-foreground">
      Location of the supporting documentation in the engagement file.
    </p>
  </div>;
}
