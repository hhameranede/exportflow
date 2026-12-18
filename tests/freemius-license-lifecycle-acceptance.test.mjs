import assert from "node:assert/strict";
import test from "node:test";
import { cleanupAcceptanceAuthUsers, insertAcceptanceAuthUsers } from "../cloudflare/customer-tenant-acceptance/freemius-license-lifecycle-probe.js";

function fakeAuthDb(columns) {
  const writes=[];
  return {
    writes,
    prepare(sql) {
      return {
        async all(){ return {results:columns.map(name=>({name}))}; },
        bind(...values){ return {sql,values,async run(){writes.push({sql,values});return {success:true};},async first(){return {count:0};}}; }
      };
    },
    async batch(statements){ writes.push(...statements.map(s=>({sql:s.sql,values:s.values}))); return []; }
  };
}
const fullSchema=["id","name","email","emailVerified","createdAt","updatedAt","twoFactorEnabled"];

test("inserts Acceptance users with the existing Better Auth schema",async()=>{
 const db=fakeAuthDb(fullSchema);
 await insertAcceptanceAuthUsers(db,{userId:"qa_license_user_1",email:"one@example.invalid",newOwnerUserId:"qa_license_new_user_1",newOwnerEmail:"two@example.invalid",now:"2026-12-18T00:00:00.000Z"});
 assert.equal(db.writes.length,2);
 assert.ok(db.writes.every(w=>w.sql.includes("name,email,emailVerified,createdAt,updatedAt")));
});

test("fails closed when required Better Auth columns are missing",async()=>{
 const db=fakeAuthDb(["id","email","emailVerified"]);
 await assert.rejects(()=>insertAcceptanceAuthUsers(db,{userId:"qa_license_user_2",email:"one@example.invalid",newOwnerUserId:"qa_license_new_user_2",newOwnerEmail:"two@example.invalid",now:"2026-12-18T00:00:00.000Z"}),/missing required column: name/);
 assert.equal(db.writes.length,0);
});

test("deletes and verifies only run-scoped synthetic users",async()=>{
 const db=fakeAuthDb(fullSchema);
 await cleanupAcceptanceAuthUsers(db,{userId:"qa_license_user_3",newOwnerUserId:"qa_license_new_user_3"});
 assert.equal(db.writes.length,1);
 assert.match(db.writes[0].sql,/DELETE FROM user WHERE id IN/);
 assert.deepEqual(db.writes[0].values,["qa_license_user_3","qa_license_new_user_3"]);
});
