# Step 05 chalane ka tareeqa (Roman Urdu)

Sab commands `step-05-relational-databases` folder ke terminal mein. Passwords aur connection strings chat ya GitHub par na daalein.

1. **Neon:** neon.tech par project `learn-mcp` banayein. Branches: `step-05`, phir `step-05` se `step-05-dev` aur `step-05-test`.
2. **.dev.vars:** `copy .dev.vars.example .dev.vars`, phir `notepad .dev.vars`.
   - `DATABASE_URL` = `step-05-dev` ki connection string
   - `TEST_DATABASE_URL` = `step-05-test` ki (tests is ke tables mita kar dobara banate hain)
   - `PROD_DATABASE_URL` = `step-05` ki
   - `BETTER_AUTH_SECRET` = koi lamba random text
3. `npm install`
4. `npm run migrate` (dev branch), phir `npm test` (6 tests pass hone chahiye)
5. `npm run migrate -- PROD_DATABASE_URL`
6. **Nayi D1:** `npx cf d1 create --name learn-mcp-step-05-auth`. Jo ID mile usay `cloudflare.config.ts` mein `PASTE_STEP_05_D1_ID` ki jagah likhein.
7. `npx cf d1 migrations apply <D1-ID>`
8. **Pehla deploy:** project folder se bahar ek file `%TEMP%\step05.env` banayein (`notepad "%TEMP%\step05.env"`), us mein do lines:
   ```
   BETTER_AUTH_SECRET=<lamba random text>
   DATABASE_URL=<step-05 branch ki connection string>
   ```
   Phir `npx cf deploy --secrets-file "%TEMP%\step05.env"` aur uske baad `del "%TEMP%\step05.env"`.
9. Browser mein `https://learn-mcp-step-05.sajidahaider889.workers.dev/login` par **Create Account**.
10. Apni company ID nikalein:
    `npx cf d1 query <D1-ID> --sql "select id, name from organization"`
11. Apni company mein data daalein: `npm run seed -- org_xxxx PROD_DATABASE_URL`
12. Claude aur ChatGPT mein `.../mcp` URL connect karein aur poochein:
    - "Sales database ka schema samjhao"
    - "Pichle mahine sab se zyada kis ne khareeda?"
    - "Top products kaun se hain?"
    - "Mahine ke hisab se revenue batao"
    - "Purani spreadsheet mein ek customer ke do shehar kyun thay?"
