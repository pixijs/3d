/**
 * Every triangle a ray crosses, in the order found: four numbers per hit, the distance, the triangle, then its u and
 * v weights; `push` grows it, so one list serves every ray
 * @internal
 */
export class RayTriangleHits {
  public count = 0;
  public data = new Float64Array(64);

  public push(t: number, triangle: number, u: number, v: number): void {
    const o = this.count++ * 4;
    if (o + 4 > this.data.length) {
      const grown = new Float64Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    this.data[o] = t;
    this.data[o + 1] = triangle;
    this.data[o + 2] = u;
    this.data[o + 3] = v;
  }
}
