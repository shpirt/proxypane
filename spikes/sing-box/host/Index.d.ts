/** One fixed libbox call per process. A successful return does not prove cleanup. */
export const checkFixture: () => Promise<number>;
