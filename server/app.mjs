import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Chess } from 'chess.js';
import {validatePosition} from '../shared/position.js';
import {openingSource,openingById,searchOpenings,recognizeOpening} from './openings.mjs';
import * as engine from './engine.mjs';
import * as opponents from './opponent-engines.mjs';
import {engineControls} from '../shared/strength-ladder.js';
import {setupOptions,practiceSnapshot,beginClock,settleClock,finishMoveClock,crownsFor,adaptiveRating,addBotChat,undoTurn,attackedPieces} from './bot-game.mjs';
import profiles from '../shared/bot-profiles.json' with {type:'json'};
import {createTrainer} from './puzzle-training.mjs';
import { lessons, puzzles, catalog } from './content.mjs';
import {curriculumCatalog} from './curriculum.mjs';
import {createCourseProgress} from './course-progress.mjs';
import {installCollections} from './game-collections.mjs';
import {installVision} from './vision-training.mjs';
import {installCourses} from './course-routes.mjs';
import {endgames,endgameById} from './endgames.mjs';
import {validateStudy,readAnnotatedPgn,writeAnnotatedPgn,portableStudy,readPortableStudy} from './study-format.mjs';
import {hostingGuard} from './hosting.mjs';
import {positionKey,reviewSignature,beginReview,appendReview} from './game-review.mjs';
import {createExplorer} from './opening-explorer.mjs';
import {installReviewPractice} from './review-practice.mjs';
import {createCoach,parseAskedMove} from './coach-explain.mjs';
import {securityConfig,securityHeaders,inviteAccepted,inviteDigest} from './security.mjs';

const derive = promisify(scrypt);
const hash = value => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const uci = move => move.from + move.to + (move.promotion || '');
function moveOn(chess, value) {
 if (typeof value !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(value)) fail(400, 'Choose a legal move, including the promotion piece when needed.');
 try { return chess.move({ from:value.slice(0,2), to:value.slice(2,4), promotion:value[4] }); }
 catch { fail(400, 'That move is not legal in this position.'); }
}
const replay = engine.replay;
const gameResult = chess => chess.isCheckmate() ? (chess.turn() === 'w' ? '0-1' : '1-0') : chess.isDraw() ? '1/2-1/2' : null;

export function createApp({databasePath = process.env.CHESSLAB_DB || resolve('data/chesslab.sqlite'), engineApi = engine, opponentApi = opponents, nowMs = Date.now, explorerCataloguePath = process.env.CHESSLAB_EXPLORER || resolve('data/explorer/catalogue.sqlite'), puzzleCataloguePath = process.env.CHESSLAB_PUZZLES || resolve('data/puzzles/catalogue.sqlite'), config = securityConfig(), coach = createCoach()} = {}) {
 if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), {recursive:true});
 const db = new DatabaseSync(databasePath);
 db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, salt TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS games (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), revision INTEGER NOT NULL, data TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS games_owner ON games(user_id);
 CREATE TABLE IF NOT EXISTS game_reviews (game_id TEXT PRIMARY KEY REFERENCES games(id), data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS progress (user_id TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL, item_id TEXT NOT NULL, PRIMARY KEY(user_id,kind,item_id));
 CREATE TABLE IF NOT EXISTS bot_results (user_id TEXT NOT NULL REFERENCES users(id), bot_id TEXT NOT NULL, crowns INTEGER NOT NULL CHECK(crowns BETWEEN 1 AND 3), PRIMARY KEY(user_id,bot_id));
 CREATE TABLE IF NOT EXISTS coach_daily (budget TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(budget,day));`);
 // Accounts record a digest of the invite code they signed up with; databases from before this column gain it empty.
 if (!db.prepare('PRAGMA table_info(users)').all().some(column=>column.name==='invite_digest')) db.exec('ALTER TABLE users ADD COLUMN invite_digest TEXT');
 const app = express(); app.disable('x-powered-by');
 if (config.trustProxy) app.set('trust proxy', config.trustProxy);
 app.use(securityHeaders(config));
 // Container and load-balancer probe: before the private-backend guard, no account data.
 app.get('/healthz',(req,res)=>{
  res.set('Cache-Control','no-store');
  try { db.prepare('SELECT 1').get(); res.json({status:'ok'}); } catch { res.status(503).json({status:'unavailable'}); }
 });
 app.use(hostingGuard());
 const rateWindows = new Map(); const pendingBot = new Set(); const pendingReview = new Set();
 function limit(key, max, period = 60000, message = 'Too many requests. Wait a minute and try again.') {
  const stamp = Date.now(); const bucket = rateWindows.get(key);
  if (!bucket || bucket.until < stamp) {
   if (rateWindows.size > 10000) for (const [id, b] of rateWindows) if (b.until < stamp) rateWindows.delete(id);
   rateWindows.set(key,{count:1,until:stamp+period}); return;
  }
  if (++bucket.count > max) fail(429, message);
 }
 const expectedOrigin = config.appOrigin || process.env.PUBLIC_ORIGIN;
 app.use((req,res,next)=>{
  if (req.path.startsWith('/api/')) res.set('Cache-Control','no-store');
  if (!['GET','HEAD','OPTIONS'].includes(req.method)) {
   const origin = req.get('origin');
   // A hosted beta knows its origin, so browser changes must say where they came from.
   if (!origin && config.appOrigin) return res.status(403).json({error:'Cross-origin changes are not allowed.'});
   if (origin) {
    let requestOrigin; try { requestOrigin = new URL(origin).origin; } catch { return res.status(403).json({error:'This request came from an invalid origin.'}); }
    if (requestOrigin !== (expectedOrigin || `${req.protocol}://${req.get('host')}`)) return res.status(403).json({error:'Cross-origin changes are not allowed.'});
   }
   if (req.get('sec-fetch-site') === 'cross-site') return res.status(403).json({error:'Cross-site changes are not allowed.'});
   if (!req.is('application/json')) return res.status(415).json({error:'Use JSON for this request.'});
  }
  next();
 });
 app.use(['/api/import','/api/import-study','/api/games/:id/study'],express.json({limit:'1mb',strict:true}));
 // Course creation and import get their larger parser in course-routes.mjs, after sign-in.
 const generalJson=express.json({limit:'256kb',strict:true});
 app.use((req,res,next)=>req.method==='POST'&&['/api/courses','/api/courses/import'].includes(req.path)?next():generalJson(req,res,next));
 app.use('/api',(req,res,next)=>{
  if (req.body && (Array.isArray(req.body) || typeof req.body !== 'object')) return res.status(400).json({error:'Expected a JSON object.'});
  req.body ??= {};
  const token = /(?:^|;\s*)chesslab_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
  if (token) req.user = db.prepare('SELECT u.id,u.username,u.invite_digest AS inviteDigest FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?').get(hash(token),Date.now());
  next();
 });
 const progress = userId => {
  const rows = userId ? db.prepare('SELECT kind,item_id FROM progress WHERE user_id=?').all(userId) : [];
  const bots = userId ? Object.fromEntries(db.prepare('SELECT bot_id,crowns FROM bot_results WHERE user_id=?').all(userId).map(r=>[r.bot_id,r.crowns])) : {};
  return {...(Object.keys(bots).length?{bots}:{}),lessons:rows.filter(x=>x.kind==='lesson').map(x=>x.item_id),puzzles:rows.filter(x=>x.kind==='puzzle').map(x=>x.item_id)};
 };
 // The server's Claude key pays for everyone on a local server. A hosted server pays only for accounts created with a
 // COACH_AI_INVITE_CODES code; removing a code from that list stops paying for the accounts that used it.
 const coachCodes = new Set(config.coachInviteCodes.map(inviteDigest));
 const coachCovered = user => !config.hosted || coachCodes.has(user?.inviteDigest);
 // On a hosted server every account made with one coach code shares that code's daily cap, so extra accounts add nothing.
 const coachBudget = user => config.hosted ? `code:${user.inviteDigest}` : `user:${user.id}`;
 const takeCoachDay = db.prepare('INSERT INTO coach_daily VALUES (?,?,1) ON CONFLICT(budget,day) DO UPDATE SET count=count+1 WHERE count<?');
 const coachUsage = {take:(budget,day,max)=>takeCoachDay.run(budget,day,max).changes>0};
 const me = user => ({user:user ? {id:user.id,username:user.username,coachAi:coachCovered(user)} : null,progress:progress(user?.id)});
 function requireUser(req,res,next) { if (!req.user) return res.status(401).json({error:'Sign in to save your game and progress.'}); next(); }
 function setSession(res,userId) {
  db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(Date.now());
  const token = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(hash(token),userId,Date.now()+7*86400000);
  res.cookie('chesslab_session',token,{httpOnly:true,sameSite:'strict',secure:config.cookieSecure,maxAge:7*86400000,path:'/'});
 }
 app.get('/api/status',async(req,res)=>res.json({engine:await engineApi.engineStatus(),billingEnabled:false,coachAi:coach.status(),inviteRequired:config.inviteCodes.length>0,hosted:config.hosted,archives:config.serveArchives}));
 app.get('/api/bots',async(req,res)=>res.json({bots:profiles,engines:await opponentApi.listOpponentEngines()}));
 app.get('/api/me',(req,res)=>res.json(me(req.user)));
 app.post('/api/register',async(req,res)=>{
  limit(`auth:${req.ip}`,15);
  const {username,password} = req.body;
  if (typeof username !== 'string' || !/^[a-zA-Z0-9_-]{3,32}$/.test(username) || typeof password !== 'string' || password.length < 10 || password.length > 128) fail(400,'Use a 3–32 character username (letters, numbers, _ or -) and a 10–128 character password.');
  if (!inviteAccepted(config.inviteCodes,req.body.inviteCode)) fail(403,'This private beta needs a valid invite code.');
  if (db.prepare('SELECT id FROM users WHERE username=?').get(username)) fail(409,'That username is already in use.');
  const salt = randomBytes(16).toString('hex'); const secret = (await derive(password,salt,64)).toString('hex');
  const user = {id:randomUUID(),username,inviteDigest:config.inviteCodes.length ? inviteDigest(req.body.inviteCode) : null};
  try { db.prepare('INSERT INTO users (id,username,salt,password_hash,created_at,invite_digest) VALUES (?,?,?,?,?,?)').run(user.id,username,salt,secret,now(),user.inviteDigest); }
  catch (e) { if (String(e.message).includes('UNIQUE')) fail(409,'That username is already in use.'); throw e; }
  setSession(res,user.id);res.status(201).json(me(user));
 });
 app.post('/api/login',async(req,res)=>{
  limit(`auth:${req.ip}`,15);
  const {username,password} = req.body;
  if (typeof username !== 'string' || username.length>32 || typeof password !== 'string' || password.length>128) fail(400,'Enter your username and password.');
  // Per-account throttle slows password guessing spread across many addresses.
  limit(`login:${username.toLowerCase()}`,10,900000,'Too many sign-in attempts for this account. Wait 15 minutes and try again.');
  const user = db.prepare('SELECT * FROM users WHERE username=?').get(username);
  const secret = await derive(password,user?.salt || 'missing-account-salt',64);
  if (!user || !timingSafeEqual(secret,Buffer.from(user.password_hash,'hex'))) fail(401,'The username or password is incorrect.');
  setSession(res,user.id);res.json(me({id:user.id,username:user.username,inviteDigest:user.invite_digest}));
 });
 app.post('/api/logout',(req,res)=>{
  const token = /(?:^|;\s*)chesslab_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(token));
  res.clearCookie('chesslab_session',{path:'/',httpOnly:true,sameSite:'strict',secure:config.cookieSecure});res.json(me(null));
 });
 const trainer=createTrainer({db,cataloguePath:puzzleCataloguePath,nowMs,insertStudy:(userId,value)=>insertGame(userId,{...value,result:gameResult(replay(value.moves,value.initialFen))})});
 app.get('/api/training/catalog',(req,res)=>res.json(trainer.catalogue()));
 app.get('/api/learn',(req,res)=>res.json(catalog()));
 app.get('/api/endgames',(req,res)=>res.json({items:endgames}));
 app.get('/api/curriculum',(req,res)=>res.json(curriculumCatalog()));
 app.get('/api/openings',(req,res)=>res.json(searchOpenings(req.query)));
 app.get('/api/openings/:id',(req,res)=>{const opening=openingById(req.params.id);if(!opening)fail(404,'Opening not found.');res.json({opening,source:openingSource});});
 const explorer=createExplorer({cataloguePath:explorerCataloguePath,db});
 app.get('/api/explorer',(req,res)=>{limit(`explorer:${req.user?.id||req.ip}`,300);res.json(explorer.position(req.query,req.user));});
 app.get('/api/explorer/games/:id',(req,res)=>{limit(`explorer:${req.user?.id||req.ip}`,300);res.json({game:explorer.game(req.params.id,req.query.source,req.user)});});
 app.use('/api',requireUser);
 installCollections(app,db);
 installVision(app,db,nowMs);
 installCourses(app,db,{nowMs});
 const owned = (req) => {
  const row = db.prepare('SELECT data FROM games WHERE id=? AND user_id=?').get(req.params.id,req.user.id);
  if (!row) fail(404,'This saved game was not found.'); return JSON.parse(row.data);
 };
 const markReviewAccess=(req,id)=>{
  if(typeof id!=='string')fail(400,'Invalid game identifier.');
  const game=owned({params:{id},user:req.user});
  if(game.source==='bot'&&!game.result&&!game.reviewUsed){game.reviewUsed=true;db.prepare('UPDATE games SET data=? WHERE id=? AND user_id=?').run(JSON.stringify(game),game.id,req.user.id);}
 };
 const expected = (req,game) => { if (!Number.isInteger(req.body.revision) || req.body.revision !== game.revision) fail(409,'This game has changed. Reload it before moving again.'); };
 const storeGame = (userId,game,oldRevision) => {
  const current = db.prepare('SELECT data FROM games WHERE id=? AND user_id=?').get(game.id,userId);
  if (!current) fail(404,'This game was not found.');
  const next = {...game,reviewUsed:game.reviewUsed||JSON.parse(current.data).reviewUsed||false,study:JSON.parse(current.data).study,studyRevision:JSON.parse(current.data).studyRevision || 0,revision:oldRevision+1,updatedAt:now()};
  next.crownsAwarded=crownsFor(next);
  db.exec('BEGIN IMMEDIATE');
  try {
   if (!db.prepare('UPDATE games SET revision=?,data=? WHERE id=? AND user_id=? AND revision=?').run(next.revision,JSON.stringify(next),next.id,userId,oldRevision).changes) fail(409,'This game changed while the request was running. Reload it to continue.');
   if(next.crownsAwarded)db.prepare('INSERT INTO bot_results VALUES (?,?,?) ON CONFLICT(user_id,bot_id) DO UPDATE SET crowns=MAX(crowns,excluded.crowns)').run(userId,next.botId,next.crownsAwarded);
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  return next;
 };
 const insertGame = (userId,values) => {
  if (db.prepare('SELECT COUNT(*) AS n FROM games WHERE user_id=?').get(userId).n >= 500) fail(409,'This account has reached the 500-game limit for this first version. Export your games before adding more.');
  const game = {id:randomUUID(),title:'Practice game',color:'w',level:2,moves:[],initialFen:null,result:null,revision:0,createdAt:now(),updatedAt:now(),study:null,studyRevision:0,source:'bot',...values};
  db.prepare('INSERT INTO games VALUES (?,?,?,?)').run(game.id,userId,game.revision,JSON.stringify(game)); return game;
 };
 app.get('/api/endgame-attempts',(req,res)=>res.json({attempts:db.prepare('SELECT data FROM games WHERE user_id=? ORDER BY rowid DESC').all(req.user.id).map(row=>JSON.parse(row.data)).filter(game=>game.practice?.endgameId&&endgameById(game.practice.endgameId)).map(game=>({id:game.id,endgameId:game.practice.endgameId,color:game.color,result:game.result,resultReason:game.resultReason,moves:game.moves.length-game.practice.startPly,engine:game.botName,engineId:game.engineId,rating:game.rating,hints:game.hintsUsed||0,undos:game.undosUsed||0,updatedAt:game.updatedAt}))}));
 app.post('/api/endgames/:id/study',(req,res)=>{
  const drill=endgameById(req.params.id);if(!drill)fail(404,'Endgame not found.');
  res.status(201).json({game:insertGame(req.user.id,{title:drill.title,source:'import',initialFen:drill.fen,color:drill.fen.split(' ')[1],endgameId:drill.id,headers:{White:'White',Black:'Black'}})});
 });
 app.get('/api/games',(req,res)=>res.json({games:db.prepare('SELECT data FROM games WHERE user_id=? ORDER BY rowid DESC').all(req.user.id).map(row=>JSON.parse(row.data))}));
 const liveGame=req=>{
  const game=owned(req);
  return settleClock(game,nowMs())?storeGame(req.user.id,game,game.revision):game;
 };
 const playable=(req,game)=>{
  expected(req,game);
  if(game.result||game.source!=='bot')fail(409,'This game is available for review, not further play.');
  return replay(game.moves,game.initialFen,game.variant);
 };
 const validatedOptions=async body=>{
  const values=setupOptions(body,profiles);
  if(!values.legacyStrength){
   const selected=(await opponentApi.listOpponentEngines()).find(e=>e.id===values.engineId);
   if(!selected)fail(400,'Choose an engine from the current catalog.');
   if(values.variant==='chess960'&&!selected.chess960)fail(400,'Choose a Chess960-capable engine.');
   if(!selected.available)fail(503,selected.reason||'This engine is unavailable on the server.');
  }
  return values;
 };
 app.post('/api/games',async(req,res)=>{
  const values=await validatedOptions(req.body);beginClock(values,nowMs());
  res.status(201).json({game:insertGame(req.user.id,values)});
 });
 app.post('/api/games/:id/practice',async(req,res)=>{
  const source=owned(req);expected(req,source);practiceSnapshot(source,req.body);
  const values=await validatedOptions({...req.body,variant:source.variant||'standard',positionNumber:null});
  db.exec('BEGIN IMMEDIATE');
  try{
   const fresh=owned(req);expected(req,fresh);const snapshot=practiceSnapshot(fresh,req.body);
   if(fresh.source==='bot'&&!fresh.result&&!fresh.reviewUsed){fresh.reviewUsed=true;db.prepare('UPDATE games SET data=? WHERE id=? AND user_id=?').run(JSON.stringify(fresh),fresh.id,req.user.id);}
   Object.assign(values,snapshot,{title:`Position practice · ${values.botName}`.slice(0,100)});beginClock(values,nowMs());
   const game=insertGame(req.user.id,values);db.exec('COMMIT');res.status(201).json({game});
  }catch(error){db.exec('ROLLBACK');throw error;}
 });
 app.get('/api/games/:id',(req,res)=>res.json({game:liveGame(req)}));
 app.post('/api/games/:id/move',(req,res)=>{
  const game=liveGame(req),chess=playable(req,game);
  if(chess.turn()!==game.color)fail(409,'Wait for your opponent to move.');
  if(game.moves.length>=1000)fail(400,'This game has reached the move limit.');
  const move=moveOn(chess,req.body.move);game.moves.push(uci(move));game.result=gameResult(chess);
  finishMoveClock(game,move.color,nowMs());
  res.json({game:storeGame(req.user.id,game,game.revision)});
 });
 app.post('/api/games/:id/bot',async(req,res)=>{
  let game=liveGame(req);const chess=playable(req,game);
  if(chess.turn()===game.color)fail(409,'It is your turn.');
  if(pendingBot.has(game.id))fail(409,'The opponent is already thinking.');
  if(game.moves.length>=1000)fail(400,'This game has reached the move limit.');
  pendingBot.add(game.id);
  try {
   game.currentRating=adaptiveRating(game);
   let decision;
   if(game.legacyStrength||!game.engineId){
    const analysis=await engineApi.analyze({moves:game.moves,initialFen:game.initialFen,variant:game.variant,movetime:[80,150,250,400,700][game.level-1],lines:1,skill:[0,4,8,14,20][game.level-1]});
    decision={move:analysis.bestmove,engine:analysis.engine,engineId:'stockfish19'};
   }else{const {skill,movetime}=engineControls(game.currentRating);decision=await opponentApi.chooseOpponentMove({engineId:game.engineId,moves:game.moves,initialFen:game.initialFen,variant:game.variant,rating:game.currentRating,...(game.botId&&game.rating<250?{profileRating:game.rating}:{}),skill,movetime,style:game.style});}
   if(!decision.move)fail(503,'The engine returned no move. Retry the opponent turn.');
   const fresh=owned(req);expected(req,fresh);
   if(settleClock(fresh,nowMs()))return res.json({game:storeGame(req.user.id,fresh,fresh.revision)});
   game={...fresh,currentRating:game.currentRating,lastEngineDecision:decision};
   const move=moveOn(chess,decision.move);game.moves.push(uci(move));game.result=gameResult(chess);
   finishMoveClock(game,move.color,nowMs());addBotChat(game,move);
   res.json({game:storeGame(req.user.id,game,game.revision)});
  }finally{pendingBot.delete(game.id);}
 });
 app.post('/api/games/:id/resign',(req,res)=>{
  const game=liveGame(req);playable(req,game);
  game.result=game.color==='w'?'0-1':'1-0';game.resultReason='Resignation';if(game.clock)game.clock.activeSince=null;
  res.json({game:storeGame(req.user.id,game,game.revision)});
 });
 app.post('/api/games/:id/undo',(req,res)=>{
  const game=liveGame(req);playable(req,game);
  if(pendingBot.has(game.id))fail(409,'Wait for the opponent to finish before taking back a turn.');
  undoTurn(game,nowMs());game.currentRating=adaptiveRating(game);
  res.json({game:storeGame(req.user.id,game,game.revision)});
 });
 app.post('/api/games/:id/hint',async(req,res)=>{
  limit(`analysis:${req.user.id}`,100);
  const game=liveGame(req),chess=playable(req,game);
  if(chess.turn()!==game.color)fail(409,'Wait for your turn before asking for a hint.');
  const analysis=await engineApi.analyze({moves:game.moves,initialFen:game.initialFen,variant:game.variant,movetime:400,lines:1});
  if(!analysis.bestmove)fail(503,'The coach returned no hint. Try again.');
  const move=moveOn(chess,analysis.bestmove),fresh=owned(req);expected(req,fresh);
  if(settleClock(fresh,nowMs()))return res.json({game:storeGame(req.user.id,fresh,fresh.revision)});
  fresh.hintsUsed=(fresh.hintsUsed||0)+1;
  res.json({move:uci(move),san:move.san,explanation:analysis.explanation||`Consider ${move.san}. Check the opponent's replies before committing.`,game:storeGame(req.user.id,fresh,fresh.revision)});
 });
 app.post('/api/games/:id/assist',async(req,res)=>{
  limit(`analysis:${req.user.id}`,100);
  const game=liveGame(req),chess=playable(req,game);
  if(chess.turn()!==game.color)fail(409,'Assistance is available on your turn.');
  const help=game.assistance||{};
  const analysis=(help.evaluation||help.suggestions||help.engine)?await engineApi.analyze({moves:game.moves,initialFen:game.initialFen,variant:game.variant,movetime:350,lines:help.engine?3:1}):null;
  const lastPlayerPly=game.moves.length-2;
  const feedback=help.feedback&&lastPlayerPly>=(game.practice?.startPly||0)?await engineApi.analyze({moves:game.moves.slice(0,lastPlayerPly),initialFen:game.initialFen,variant:game.variant,playedMove:game.moves[lastPlayerPly],movetime:350,lines:1}):null;
  const fresh=owned(req);expected(req,fresh);
  if(settleClock(fresh,nowMs()))return res.json({analysis:null,feedback:null,threats:[],game:storeGame(req.user.id,fresh,fresh.revision)});
  res.json({analysis,feedback,threats:help.threats?attackedPieces(game):[],game:fresh});
 });
 const courseProgress=createCourseProgress({db,nowMs});
 app.get('/api/lesson-progress',(req,res)=>res.json(courseProgress.list(req.user.id)));
 app.post('/api/course-lessons/:id/start',(req,res)=>res.status(201).json(courseProgress.start(req.user.id,req.params.id,req.body)));
 app.post('/api/course-lessons/:id/action',(req,res)=>res.json(courseProgress.act(req.user.id,req.params.id,req.body)));
 app.get('/api/rush',(req,res)=>res.json(trainer.rush.state(req.user.id)));
 app.post('/api/rush/start',(req,res)=>res.status(201).json(trainer.rush.start(req.user.id,req.body)));
 app.get('/api/rush/:id',(req,res)=>res.json(trainer.rush.get(req.user.id,req.params.id)));
 app.post('/api/rush/:id/action',(req,res)=>res.json(trainer.rush.act(req.user.id,req.params.id,req.body)));
 app.post('/api/rush/:id/retry',(req,res)=>res.status(201).json({attempt:trainer.rush.retry(req.user.id,req.params.id,req.body.index)}));
 app.get('/api/training',(req,res)=>res.json(trainer.state(req.user.id)));
 app.post('/api/training/start',(req,res)=>res.status(201).json({attempt:trainer.start(req.user.id,req.body)}));
 app.get('/api/training/:id',(req,res)=>res.json({attempt:trainer.get(req.user.id,req.params.id)}));
 app.post('/api/training/:id/action',(req,res)=>res.json(trainer.act(req.user.id,req.params.id,req.body)));
 app.post('/api/training/:id/study',(req,res)=>res.status(201).json({game:trainer.study(req.user.id,req.params.id)}));
 app.post('/api/openings/recognize',(req,res)=>{limit(`opening:${req.user.id}`,300);const opening=recognizeOpening(req.body.moves,req.body.initialFen,req.body.variant);if(req.body.gameId!==undefined)markReviewAccess(req,req.body.gameId);res.json({opening,source:openingSource});});
 app.post('/api/openings/:id/study',(req,res)=>{
  const opening=openingById(req.params.id);if(!opening)fail(404,'Opening not found.');
  res.status(201).json({game:insertGame(req.user.id,{title:opening.name,source:'import',moves:[...opening.moves],opening:{id:opening.id,name:opening.name,eco:opening.eco},headers:{White:'White',Black:'Black'}})});
 });
 app.post('/api/positions',(req,res)=>{
  let position;try{position=validatePosition(req.body.fen,req.body.variant);}catch(error){fail(400,error.message);}
  const title=req.body.title??'Custom position';if(typeof title!=='string'||!title.trim()||title.length>100)fail(400,'Use a position title of 1–100 characters.');
  res.status(201).json({game:insertGame(req.user.id,{title:title.trim(),source:'import',positionSetup:true,...(req.body.variant==='chess960'?{variant:'chess960'}:{}),initialFen:position.fen,color:position.chess.turn(),result:gameResult(position.chess),headers:{White:'White',Black:'Black'}})});
 });
 app.post('/api/import',(req,res)=>res.status(201).json({game:insertGame(req.user.id,readAnnotatedPgn(req.body.pgn))}));
 app.post('/api/import-study',(req,res)=>res.status(201).json({game:insertGame(req.user.id,readPortableStudy(req.body))}));
 app.get('/api/games/:id/pgn',(req,res)=>{
  const game=owned(req);res.type('text/plain').set('Content-Disposition',`attachment; filename="askthemove-${game.id}.pgn"`).send(writeAnnotatedPgn(game,req.user.username));
 });
 app.get('/api/games/:id/study-file',(req,res)=>{
  const game=owned(req);res.set('Content-Disposition',`attachment; filename="askthemove-${game.id}.chesslab.json"`).json(portableStudy(game,req.user.username));
 });
 app.post('/api/games/:id/study',(req,res)=>{
  const game=owned(req);
  if (!Number.isInteger(req.body.studyRevision) || req.body.studyRevision !== (game.studyRevision || 0)) fail(409,'This study changed in another tab. Keep your draft and reload before saving again.');
  game.study=validateStudy(req.body.study,game);game.studyRevision=(game.studyRevision || 0)+1;
  // Study edits keep the move revision stable; storeGame merges the latest saved study after asynchronous engine work.
  game.updatedAt=now();
  db.prepare('UPDATE games SET data=? WHERE id=? AND user_id=?').run(JSON.stringify(game),game.id,req.user.id);
  res.json({game});
 });
 const savedReview=game=>{
  const row=db.prepare('SELECT data FROM game_reviews WHERE game_id=?').get(game.id);
  const report=row?JSON.parse(row.data):null;
  return report?.positionKey===positionKey(game)?report:null;
 };
 installReviewPractice(app,db,{owned,savedReview,analyze:engineApi.analyze,limit});
 app.get('/api/games/:id/review',(req,res)=>res.json({review:savedReview(owned(req))}));
 app.post('/api/games/:id/review',async(req,res)=>{
  const game=owned(req);expected(req,game);
  if(game.source==='bot'&&!game.result)fail(409,'Finish this bot game before reviewing the whole game.');
  if(!game.moves.length)fail(400,'There are no moves to review yet.');
  const {movetime=1000,threads=1,after}=req.body;
  if(!Number.isInteger(movetime)||movetime<50||movetime>90000||!Number.isInteger(threads)||threads<1||threads>8)fail(400,'Choose a search time from 50 to 90000 ms and 1 to 8 threads.');
  const limits={movetime,threads,lines:1,engineId:'stockfish19'};
  const stored=db.prepare('SELECT data FROM game_reviews WHERE game_id=?').get(game.id);
  const prior=stored?JSON.parse(stored.data):null;
  const report=prior?.signature===reviewSignature(game,limits)?prior:beginReview(game,limits);
  if(!Number.isInteger(after)||after!==report.entries.length)fail(409,'Review progress changed. Reload the saved report before continuing.');
  if(report.complete)return res.json({review:report});
  if(pendingReview.has(game.id))fail(409,'This game is already being reviewed. Pause or wait for that step to finish.');
  limit(`review:${req.user.id}`,1500,3600000);
  const controller=new AbortController(),abort=()=>{if(!res.writableEnded)controller.abort();};res.on('close',abort);pendingReview.add(game.id);
  try{
   const analysis=await engineApi.analyze({...limits,moves:game.moves.slice(0,after),initialFen:game.initialFen,variant:game.variant,playedMove:game.moves[after]},{signal:controller.signal});
   if(controller.signal.aborted)fail(499,'Review paused. Completed moves are saved.');
   const fresh=owned(req);if(fresh.revision!==game.revision||positionKey(fresh)!==positionKey(game))fail(409,'The game changed while reviewing. Reload it before continuing.');
   const next=appendReview(report,game,analysis);
   // ponytail: one saved JSON report per game; use per-move rows if large reviews dominate writes.
   const saved=db.prepare('INSERT INTO game_reviews (game_id,data) VALUES (?,?) ON CONFLICT(game_id) DO UPDATE SET data=excluded.data WHERE game_reviews.data=?').run(game.id,JSON.stringify(next),stored?.data??null);
   if(!saved.changes)fail(409,'The saved review changed in another process. Reload it before continuing.');
   res.json({review:next});
  }finally{pendingReview.delete(game.id);res.off('close',abort);}
 });
 app.post('/api/analyze',async(req,res)=>{
  limit(`analysis:${req.user.id}`,100);
  if(req.body.gameId!==undefined)markReviewAccess(req,req.body.gameId);
  const controller=new AbortController();
  const cancel=()=>{if(!res.writableEnded)controller.abort();};
  res.once('close',cancel);
  try {
   const analysis=await engineApi.analyze(req.body,{signal:controller.signal});
   // Evidence is kept only for accounts that can ask Claude, so other accounts cannot crowd it out.
   const evidenceId=coachCovered(req.user)?coach.remember(req.user.id,req.body,analysis):undefined;
   res.json(evidenceId?{...analysis,evidenceId}:analysis);
  }
  finally {res.removeListener('close',cancel);}
 });
 // Saved whole-game review steps are server-produced evidence for the same position and move.
 const reviewedEvidence=(req,{gameId,moves,initialFen,variant,playedMove})=>{
  if(typeof gameId!=='string'||typeof playedMove!=='string')return null;
  const game=owned({params:{id:gameId},user:req.user}),entry=savedReview(game)?.entries[moves.length];
  const samePosition=(game.initialFen??null)===(initialFen??null)&&(game.variant||'standard')===(variant||'standard')&&moves.every((move,index)=>game.moves[index]===move);
  return samePosition&&game.moves[moves.length]===playedMove&&entry?.analysis?.played?.move===playedMove?entry.analysis:null;
 };
 app.post('/api/coach/explain',async(req,res)=>{
  limit(`analysis:${req.user.id}`,100);
  const {gameId,moves=[],initialFen=null,variant,playedMove,evidenceId,question}=req.body;
  if(gameId!==undefined)markReviewAccess(req,gameId);
  if(playedMove!==undefined&&typeof playedMove!=='string')fail(400,'Choose a legal move in UCI notation.');
  const board=replay(moves,initialFen,variant);
  const asked=question===undefined?null:parseAskedMove(board,question);
  if(!asked&&playedMove!==undefined)replay([...moves,playedMove],initialFen,variant);
  const controller=new AbortController(),cancel=()=>{if(!res.writableEnded)controller.abort();};
  res.once('close',cancel);
  try{
   const position={moves,initialFen,variant,playedMove:asked?asked.uci:playedMove};
   const recalled=asked?null:coach.recall(req.user.id,evidenceId,position);
   // The explanation must rest on the lines the panel shows. When that evidence has expired, predates a restart or
   // belongs to another position, a fresh search with other settings could cite moves the panel never showed.
   // An account that is no longer covered gets the not_covered summary instead, whatever evidence it still holds.
   if(!asked&&evidenceId!==undefined&&!recalled&&coachCovered(req.user))fail(409,'This analysis has expired on the server. Run the analysis again, then ask.');
   const analysis=recalled||(!asked&&reviewedEvidence(req,{gameId,...position}))
    ||await engineApi.analyze({...position,movetime:coach.engineMovetime,lines:3},{signal:controller.signal});
   if((position.playedMove??null)!==(analysis.played?.move??null))fail(503,'The engine evidence does not match this move. Try again.');
   res.json(await coach.explain({userId:req.user.id,analysis,moves,initialFen,variant,asked,serverKey:coachCovered(req.user),budget:coachBudget(req.user),usage:coachUsage,signal:controller.signal}));
  }finally{res.removeListener('close',cancel);}
 });
 app.post('/api/lessons/:id/answer',(req,res)=>{
  const lesson=lessons.find(x=>x.id===req.params.id);if(!lesson)fail(404,'Lesson not found.');
  if(!Number.isInteger(req.body.choice)||req.body.choice<0||req.body.choice>=lesson.choices.length)fail(400,'Choose one of the answers.');
  const correct=req.body.choice===lesson.answer;
  if(correct)db.prepare('INSERT OR IGNORE INTO progress VALUES (?,?,?)').run(req.user.id,'lesson',lesson.id);
  res.json({correct,explanation:lesson.explanation,progress:progress(req.user.id)});
 });
 app.post('/api/puzzles/:id/answer',(req,res)=>{
  const puzzle=puzzles.find(x=>x.id===req.params.id);if(!puzzle)fail(404,'Puzzle not found.');
  const {moves}=req.body;
  if(!Array.isArray(moves)||!moves.length||moves.length>puzzle.solution.length||moves.length%2!==1||!moves.every(m=>typeof m==='string')) fail(400,'Submit your move and the replies already shown in this puzzle.');
  const solvedBoard=replay(moves,puzzle.fen);
  const matingMove=puzzle.theme==='Mate in one'&&moves.length===1&&solvedBoard.isCheckmate();
  const correct=matingMove||moves.every((m,i)=>m===puzzle.solution[i]);const complete=correct&&moves.length===puzzle.solution.length;
  if(complete)db.prepare('INSERT OR IGNORE INTO progress VALUES (?,?,?)').run(req.user.id,'puzzle',puzzle.id);
  res.json({correct,complete,reply:correct&&!complete?puzzle.solution[moves.length]:null,explanation:complete?(matingMove?`${solvedBoard.history().at(-1)} is checkmate: the opposing king has no legal escape from check.`:puzzle.explanation):correct?'Correct. Consider the opponent’s reply and continue.':'That is not the intended solution. Try again or reveal the hint.',progress:progress(req.user.id)});
 });
 app.use('/api',(req,res)=>res.status(404).json({error:'This API route does not exist.'}));
 app.use((error,req,res,next)=>{
  if(res.headersSent)return next(error);
  const status=Number.isInteger(error.status)&&error.status>=400&&error.status<600?error.status:500;
  if(status===500)console.error('Request failed:',error.message);
  res.status(status).json({error:status===500?'The request could not be saved. Retry; your existing games are preserved.':error.type==='entity.parse.failed'?'The request body is not valid JSON.':error.message});
 });
 return {app,db,config,close:()=>{trainer.close();explorer.close();db.close();}};
}
