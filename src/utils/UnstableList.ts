type IndexKey<T> = { [K in keyof T]-?: Exclude<T[K], undefined> extends number ? K : never }[keyof T];

type Indexed<T> = Record<IndexKey<T>, number>;

/**
 * A list that adds and removes an item in constant time, such as a material's {@link BaseMaterial3D#users | users}
 *
 * Each item keeps its place in a number field the list names, so an item is in one list per field at a time. Removing
 * an item moves the last one into its slot, so `items` has no fixed order, and adding an item twice lists it twice.
 * @category rendering
 * @advanced
 */
export class UnstableList<T> {
  /** The listed items; change it only through `add`, `remove` and `clear` */
  public items: T[] = [];
  private readonly _indexKey: IndexKey<T>;

  /**
   * @param indexKey - The item field that holds its place: `-1` or unset while unlisted, and one field per list.
   * @internal
   */
  constructor(indexKey: IndexKey<T>) {
    this._indexKey = indexKey;
  }

  /**
   * Adds an item at the end
   * @param item - An item that isn't in the list.
   */
  public add(item: T): void {
    (item as Indexed<T>)[this._indexKey] = this.items.length;
    this.items.push(item);
  }

  /**
   * Removes an item, and does nothing for one that isn't listed
   * @param item - The item to remove.
   */
  public remove(item: T): void {
    const index = (item as Indexed<T>)[this._indexKey];

    if (index > -1) {
      const lastIndex = this.items.length - 1;
      const lastItem = this.items[lastIndex];

      this.items[index] = lastItem;
      (lastItem as Indexed<T>)[this._indexKey] = index;

      this.items.length = lastIndex;

      (item as Indexed<T>)[this._indexKey] = -1;
    }
  }

  /** Removes every item */
  public clear(): void {
    for (let i = 0; i < this.items.length; i++) {
      (this.items[i] as Indexed<T>)[this._indexKey] = -1;
    }
    this.items.length = 0;
  }
}
