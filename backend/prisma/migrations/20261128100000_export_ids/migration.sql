ALTER TABLE "Drink" ADD COLUMN "exportId" TEXT DEFAULT gen_random_uuid()::text;
ALTER TABLE "Entry" ADD COLUMN "exportId" TEXT DEFAULT gen_random_uuid()::text;

UPDATE "Drink" SET "exportId" = gen_random_uuid()::text;
UPDATE "Entry" SET "exportId" = gen_random_uuid()::text;

ALTER TABLE "Drink" ALTER COLUMN "exportId" SET NOT NULL;
ALTER TABLE "Entry" ALTER COLUMN "exportId" SET NOT NULL;
ALTER TABLE "Drink" ADD CONSTRAINT "Drink_exportId_nonempty" CHECK ("exportId" <> '');
ALTER TABLE "Entry" ADD CONSTRAINT "Entry_exportId_nonempty" CHECK ("exportId" <> '');
CREATE UNIQUE INDEX "Drink_userId_exportId_key" ON "Drink"("userId", "exportId");
CREATE UNIQUE INDEX "Entry_userId_exportId_key" ON "Entry"("userId", "exportId");
