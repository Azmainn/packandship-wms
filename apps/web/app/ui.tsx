import type { InputHTMLAttributes, ReactNode } from "react";

/** A white sheet on the grey page, with a small grey label over the title. */
export function Sheet(props: {
  label: string;
  title: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <main className={props.wide ? "sheet wide" : "sheet"}>
      <p className="label">{props.label}</p>
      <h1>{props.title}</h1>
      {props.children}
    </main>
  );
}

export function Field(props: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  const { label, ...input } = props;
  return (
    <label className="field">
      <span>{label}</span>
      <input {...input} />
    </label>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p className="error" role="alert">
      {children}
    </p>
  );
}
