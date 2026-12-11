-- Sign in with Google.
-- googleId: Google's stable account id (ID token `sub`); unique so one Google
-- account maps to exactly one user.
-- passwordHash becomes nullable: accounts created through Google have no
-- password until the user sets one through forgot-password.

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "googleId" TEXT,
ALTER COLUMN "passwordHash" DROP NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "User_googleId_key" ON "User"("googleId");
