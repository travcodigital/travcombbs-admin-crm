const SRC = new URL("../src/", import.meta.url);

export async function resolve(specifier, context, next) {
  const target = specifier.startsWith("@/") ? new URL(specifier.slice(2), SRC).href : specifier;
  try {
    return await next(target, context);
  } catch (error) {
    // `next/headers` etc.: Node needs the file name that Next's bundler resolves on its own.
    if (error?.code === "ERR_MODULE_NOT_FOUND" && /^next\/[a-z]+$/.test(specifier)) return next(`${specifier}.js`, context);
    const local = target.startsWith(".") || target.startsWith("file:");
    if (error?.code === "ERR_MODULE_NOT_FOUND" && local && !/\.[cm]?[jt]sx?$/.test(target)) return next(`${target}.ts`, context);
    throw error;
  }
}
