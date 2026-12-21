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

/** Previous and next page buttons for a cursor paged list; hidden when there is one page. */
export function Pager(props: {
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
}) {
  if (!props.hasPrevious && !props.hasNext) return null;
  return (
    <div className="row" style={{ marginTop: 16 }}>
      <button type="button" disabled={!props.hasPrevious} onClick={props.onPrevious}>
        Previous
      </button>
      <button type="button" disabled={!props.hasNext} onClick={props.onNext}>
        Next
      </button>
    </div>
  );
}
