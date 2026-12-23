/** A person in a list, on one line: the name, then the email in grey. */
export function PersonCell({ name, email }: { name: string; email: string }) {
  return (
    <span className="inline-flex items-baseline gap-2">
      <span className="font-medium">{name}</span>
      <span className="text-muted-foreground">{email}</span>
    </span>
  );
}
