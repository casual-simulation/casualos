-- Normalizes the names of existing custom domains (#904):
-- lower-cases them, removes surrounding whitespace and removes a trailing dot.
-- New names are already normalized by the server when they are added.
-- (Converting internationalized names to punycode can't be done in SQL, so those names are left as they are.)

-- 1. Remove duplicate domains within a studio that only differ by their normalization.
--    Keep the verified one if there is one, then the one that is already normalized, then the oldest.
DELETE FROM "CustomDomain"
WHERE "id" IN (
    SELECT "id" FROM (
        SELECT "id", ROW_NUMBER() OVER (
            PARTITION BY "studioId", (CASE WHEN substr(lower(trim("domainName")), -1) = '.' THEN substr(lower(trim("domainName")), 1, length(trim("domainName")) - 1) ELSE lower(trim("domainName")) END)
            ORDER BY
                (CASE WHEN "verified" = 1 THEN 0 ELSE 1 END),
                (CASE WHEN "domainName" = (CASE WHEN substr(lower(trim("domainName")), -1) = '.' THEN substr(lower(trim("domainName")), 1, length(trim("domainName")) - 1) ELSE lower(trim("domainName")) END) THEN 0 ELSE 1 END),
                "createdAt",
                "id"
        ) AS "rank"
        FROM "CustomDomain"
    ) AS "ranked"
    WHERE "rank" > 1
);

-- 2. Only one studio can have a verified domain with a given name.
--    If several studios verified names that only differ by their normalization, then keep the one that is already normalized
--    (since that is the one that requests have been matching), then the oldest, and unverify the others.
UPDATE "CustomDomain"
SET "verified" = NULL
WHERE "id" IN (
    SELECT "id" FROM (
        SELECT "id", ROW_NUMBER() OVER (
            PARTITION BY (CASE WHEN substr(lower(trim("domainName")), -1) = '.' THEN substr(lower(trim("domainName")), 1, length(trim("domainName")) - 1) ELSE lower(trim("domainName")) END)
            ORDER BY
                (CASE WHEN "domainName" = (CASE WHEN substr(lower(trim("domainName")), -1) = '.' THEN substr(lower(trim("domainName")), 1, length(trim("domainName")) - 1) ELSE lower(trim("domainName")) END) THEN 0 ELSE 1 END),
                "createdAt",
                "id"
        ) AS "rank"
        FROM "CustomDomain"
        WHERE "verified" = 1
    ) AS "ranked"
    WHERE "rank" > 1
);

-- 3. Normalize the names.
UPDATE "CustomDomain"
SET "domainName" = (CASE WHEN substr(lower(trim("domainName")), -1) = '.' THEN substr(lower(trim("domainName")), 1, length(trim("domainName")) - 1) ELSE lower(trim("domainName")) END)
WHERE "domainName" <> (CASE WHEN substr(lower(trim("domainName")), -1) = '.' THEN substr(lower(trim("domainName")), 1, length(trim("domainName")) - 1) ELSE lower(trim("domainName")) END);
