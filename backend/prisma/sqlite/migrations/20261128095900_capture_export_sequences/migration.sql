CREATE TABLE "_export_id_sequences" ("name" TEXT NOT NULL PRIMARY KEY, "seq" INTEGER NOT NULL);
INSERT INTO "_export_id_sequences" ("name", "seq")
SELECT "name", "seq" FROM sqlite_sequence WHERE "name" IN ('Drink', 'Entry');
