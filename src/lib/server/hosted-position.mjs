// A single, short transaction, independent of the long-lived inference process.
// Only the hashed account + document revision key and the numeric cursor are stored.
export const cursorProgram=String.raw`
const {DatabaseSync}=require("node:sqlite");
const {key,base,write}=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));
const db=new DatabaseSync(process.argv[2]);
db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
try{
  db.exec("CREATE TABLE IF NOT EXISTS reading_position (identity TEXT PRIMARY KEY, state TEXT NOT NULL)");
  const row=db.prepare("SELECT state FROM reading_position WHERE identity=?").get(key);
  let progress=row ? JSON.parse(row.state) : null;
  const version=progress ? progress.version : base;
  if(write){
    // Reject malformed preimages before either replay or compare-and-swap.
    if(!Number.isSafeInteger(version)||version<0||!Number.isSafeInteger(write.version)||write.version<0||
      !Number.isSafeInteger(write.page)||write.page<1||!Number.isFinite(write.offset)||write.offset<0||write.offset>1||
      typeof write.op!=="string"||!write.op)throw Error("conflict");
    if(progress && progress.op===write.op){
      if(progress.page!==write.page || progress.offset!==write.offset || write.version+1!==version) throw Error("conflict");
    }else{
      if(write.version!==version)throw Error("conflict");
      progress={page:write.page,offset:write.offset,op:write.op,version:version+1,updatedAt:new Date().toISOString()};
      db.prepare("INSERT INTO reading_position VALUES(?,?) ON CONFLICT(identity) DO UPDATE SET state=excluded.state").run(key,JSON.stringify(progress));
    }
  }
  db.exec("COMMIT");
  process.stdout.write(JSON.stringify({progress}));
}catch(error){
  db.exec("ROLLBACK");
  if(error.message!=="conflict")throw error;
  process.stdout.write(JSON.stringify({conflict:true}));
}finally{db.close()}
`;
