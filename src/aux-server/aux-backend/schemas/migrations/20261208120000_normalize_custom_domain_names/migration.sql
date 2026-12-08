-- Normalizes the names of existing custom domains (#904):
-- lower-cases them, removes surrounding whitespace and removes a trailing dot.
-- New names are already normalized by the server when they are added.
-- (Converting internationalized names to punycode can't be done in SQL, so those names are left as they are.)

-- 1. Remove duplicate domains within a studio that only differ by their normalization.
--    Keep the verified one if there is one, then the one that is already normalized, then the oldest.
DELETE FROM "public"."CustomDomain"
WHERE "id" IN (
    SELECT "id" FROM (
        SELECT "id", ROW_NUMBER() OVER (
            PARTITION BY "studioId", regexp_replace(lower(trim("domainName")), '\.$', '')
            ORDER BY
                (CASE WHEN "verified" = true THEN 0 ELSE 1 END),
                (CASE WHEN "domainName" = regexp_replace(lower(trim("domainName")), '\.$', '') THEN 0 ELSE 1 END),
                "createdAt",
                "id"
        ) AS "rank"
        FROM "public"."CustomDomain"
    ) AS "ranked"
    WHERE "rank" > 1
);

-- 2. Only one studio can have a verified domain with a given name.
--    If several studios verified names that only differ by their normalization, then keep the one that is already normalized
--    (since that is the one that requests have been matching), then the oldest, and unverify the others.
UPDATE "public"."CustomDomain"
SET "verified" = NULL
WHERE "id" IN (
    SELECT "id" FROM (
        SELECT "id", ROW_NUMBER() OVER (
            PARTITION BY regexp_replace(lower(trim("domainName")), '\.$', '')
            ORDER BY
                (CASE WHEN "domainName" = regexp_replace(lower(trim("domainName")), '\.$', '') THEN 0 ELSE 1 END),
                "createdAt",
                "id"
        ) AS "rank"
        FROM "public"."CustomDomain"
        WHERE "verified" = true
    ) AS "ranked"
    WHERE "rank" > 1
);

-- 3. Normalize the names.
UPDATE "public"."CustomDomain"
SET "domainName" = regexp_replace(lower(trim("domainName")), '\.$', '')
WHERE "domainName" <> regexp_replace(lower(trim("domainName")), '\.$', '');
