/**
 * Prisma's MariaDB driver adapter requires the `mariadb://` URL scheme,
 * while Prisma CLI and the MariaDB Node client use `mysql://` as well.
 * Keep the configured URL compatible with those tools and normalize only
 * when constructing the Prisma driver adapter.
 */
export function mariaDbAdapterUrl(databaseUrl: string) {
  return databaseUrl.replace(/^mysql:\/\//i, "mariadb://");
}
