/** @internal */
export function resolveUri(basePath: string, uri: string): string {
  return /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(uri) ? uri : basePath + uri;
}
