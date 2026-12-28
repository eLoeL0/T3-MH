import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";

// Any HTTP answer from one provider API proves the connection is back; two hosts keep one outage or block from hiding it.
const PROBE_URLS = ["https://api.anthropic.com/", "https://api.openai.com/"];
const PROBE_TIMEOUT = Duration.seconds(5);

export class ConnectivityProbe extends Context.Service<
  ConnectivityProbe,
  { readonly isOnline: Effect.Effect<boolean> }
>()("t3/orchestration-v2/ConnectivityProbe") {}

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const answers = Effect.fn("ConnectivityProbe.answers")(
    function* (url: string) {
      return Option.isSome(yield* httpClient.head(url).pipe(Effect.timeoutOption(PROBE_TIMEOUT)));
    },
    Effect.scoped,
    Effect.orElseSucceed(() => false),
  );
  const isOnline = Effect.forEach(PROBE_URLS, answers, { concurrency: "unbounded" }).pipe(
    Effect.map((results) => results.some(Boolean)),
    Effect.withSpan("ConnectivityProbe.isOnline"),
  );
  return ConnectivityProbe.of({ isOnline });
});

export const layer = Layer.effect(ConnectivityProbe, make);
