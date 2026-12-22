import { UsageError } from "../scripts/lib/cli";
import { databaseTarget, openDirectDatabase } from "../scripts/lib/direct-db";

const URL_WITH_SECRET = "postgresql://app:s3cret-pass@ep-test-123.us-east-2.aws.neon.tech/neondb";

describe("databaseTarget", () => {
  it.each([
    "?sslmode=require&channel_binding=require",
    "?sslmode=verify-full&sslrootcert=/etc/ssl/neon.pem&connect_timeout=10&application_name=backfill",
  ])("returns the host and database without the credentials for %s", (query) => {
    expect(databaseTarget(`${URL_WITH_SECRET}${query}`)).toStrictEqual({
      host: "ep-test-123.us-east-2.aws.neon.tech",
      database: "neondb",
    });
  });

  it.each([
    { case: "a quoted URL", url: `"${URL_WITH_SECRET}"` },
    { case: "a leading space", url: ` ${URL_WITH_SECRET}` },
    { case: "a stray % sign", url: URL_WITH_SECRET.replace("s3cret-pass", "s3cret-pass%zz") },
    { case: "another scheme", url: URL_WITH_SECRET.replace("postgresql:", "https:") },
    ...["host", "hostaddr", "port", "dbname", "user", "options"].map((param) => ({
      case: `?${param}=`,
      url: `${URL_WITH_SECRET}?sslmode=require&${param}=ep-prod-999.us-east-2.aws.neon.tech`,
    })),
    { case: "an empty host", url: "postgresql://app:s3cret-pass@/neondb" },
    { case: "no authority", url: "postgresql:///neondb" },
    { case: "a socket path", url: "postgresql://app:s3cret-pass@%2Fvar%2Frun%2Fpostgresql/neondb" },
  ])("rejects $case without echoing it", ({ url }) => {
    expect(() => databaseTarget(url)).toThrow(UsageError);
    try {
      databaseTarget(url);
    } catch (error) {
      expect((error as Error).message).not.toContain("s3cret-pass");
      expect((error as Error).message).not.toContain("ep-prod-999");
    }
  });
});

describe("openDirectDatabase", () => {
  const original = process.env.DATABASE_DIRECT_URL;
  afterEach(() => {
    if (original === undefined) delete process.env.DATABASE_DIRECT_URL;
    else process.env.DATABASE_DIRECT_URL = original;
  });

  it.each([
    { case: "no URL", url: undefined, confirm: "ep-test-123.us-east-2.aws.neon.tech" },
    { case: "no --confirm", url: URL_WITH_SECRET, confirm: undefined },
    { case: "another host", url: URL_WITH_SECRET, confirm: "ep-prod-999.us-east-2.aws.neon.tech" },
  ])("refuses to open with $case", ({ url, confirm }) => {
    if (url === undefined) delete process.env.DATABASE_DIRECT_URL;
    else process.env.DATABASE_DIRECT_URL = url;

    expect(() => openDirectDatabase(confirm)).toThrow(UsageError);
  });

  it("opens a lazy connection when --confirm names the host", async () => {
    process.env.DATABASE_DIRECT_URL = URL_WITH_SECRET;

    const direct = openDirectDatabase("ep-test-123.us-east-2.aws.neon.tech");

    expect(direct).toMatchObject({
      host: "ep-test-123.us-east-2.aws.neon.tech",
      database: "neondb",
    });
    expect(Object.keys(direct.repos)).toContain("playlists");
    await direct.close();
  });
});
