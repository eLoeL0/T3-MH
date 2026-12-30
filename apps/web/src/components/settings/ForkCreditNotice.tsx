// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
const LINK_CLASS = "text-foreground underline underline-offset-2";

/** Credits the upstream project. The build keeps the "T3 Code" after "original project,". */
export function ForkCreditNotice() {
  return (
    <p className="px-3 text-sm text-muted-foreground sm:px-4">
      M3 Code is a fork of the original project, T3 Code. Visit the original on{" "}
      <a
        className={LINK_CLASS}
        href="https://github.com/pingdotgg/t3code"
        target="_blank"
        rel="noreferrer noopener"
      >
        GitHub
      </a>{" "}
      or its{" "}
      <a className={LINK_CLASS} href="https://t3.codes" target="_blank" rel="noreferrer noopener">
        official website
      </a>
      .
    </p>
  );
}
