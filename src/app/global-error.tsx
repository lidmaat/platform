"use client";

// The last resort: the root layout itself failed, so there is no language, no provider and no
// styles to lean on. Both languages, plain markup.
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="nl">
      <body style={{ fontFamily: "system-ui, sans-serif", maxWidth: "28rem", margin: "6rem auto", padding: "0 1rem", textAlign: "center" }}>
        <h1 style={{ fontSize: "1.25rem" }}>Er ging iets mis / Something went wrong</h1>
        <p>Probeer het opnieuw. / Please try again.</p>
        <button type="button" onClick={() => retry()} style={{ padding: "0.5rem 1rem" }}>
          Opnieuw proberen / Try again
        </button>
      </body>
    </html>
  );
}
