PRAGMA foreign_keys=OFF;

CREATE TABLE "new_Drink" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "exportId" TEXT NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', abs(random() % 4) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))) CHECK ("exportId" <> ''),
    "name" TEXT NOT NULL,
    "volumeMl" INTEGER NOT NULL,
    "alcoholPct" REAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Drink_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Drink" SELECT "id", "exportId", "name", "volumeMl", "alcoholPct", "userId", "createdAt" FROM "Drink";

CREATE TABLE "new_Entry" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "exportId" TEXT NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', abs(random() % 4) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))) CHECK ("exportId" <> ''),
    "date" DATETIME NOT NULL,
    "quantity" INTEGER NOT NULL,
    "drinkId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Entry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Entry_drinkId_fkey" FOREIGN KEY ("drinkId") REFERENCES "Drink" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Entry" SELECT "id", "exportId", "date", "quantity", "drinkId", "userId", "createdAt" FROM "Entry";

DROP TABLE "Entry";
DROP TABLE "Drink";
ALTER TABLE "new_Drink" RENAME TO "Drink";
ALTER TABLE "new_Entry" RENAME TO "Entry";
CREATE UNIQUE INDEX "Drink_userId_exportId_key" ON "Drink"("userId", "exportId");
CREATE UNIQUE INDEX "Entry_userId_exportId_key" ON "Entry"("userId", "exportId");
UPDATE sqlite_sequence SET seq = max(seq, (SELECT saved.seq FROM "_export_id_sequences" AS saved WHERE saved.name = sqlite_sequence.name))
WHERE name IN (SELECT name FROM "_export_id_sequences");
INSERT INTO sqlite_sequence ("name", "seq")
SELECT saved.name, saved.seq FROM "_export_id_sequences" AS saved
WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE sqlite_sequence.name = saved.name);
DROP TABLE "_export_id_sequences";
PRAGMA foreign_key_check;
PRAGMA foreign_keys=ON;
