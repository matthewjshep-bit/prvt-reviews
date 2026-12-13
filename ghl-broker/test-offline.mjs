// The integration fixtures must never reach geocoders, live CRM or paid services.
// Tests can install their own fetch stubs and exercise the local Express server.
const localFetch = globalThis.fetch;
globalThis.fetch = (input, ...args) => {
  const url = new URL(input.url || input);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    return Promise.reject(new Error("External fetch blocked in offline tests"));
  return localFetch(input, ...args);
};
