// Isolated actual HTTP acceptance; no production connection or external email.
import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { setTestAppsScriptDispatcher } from './services/email.js';

test('paid registration actual HTTP acceptance', async () => {
 const mongo = await MongoMemoryReplSet.create({replSet:{count:1}});
 process.env.NODE_ENV = 'test'; process.env.MONGO_URI = mongo.getUri();
 process.env.MONGO_DB_NAME = 'isolated_paid_acceptance';
 process.env.ADMIN_NOTIFICATION_EMAIL = 'admin@example.test'; process.env.FRONTEND_URL = 'https://example.test';
 assert.match(process.env.MONGO_URI, /^mongodb:\/\/127\.0\.0\.1:/);
 const originalConnect = mongoose.connect.bind(mongoose);
 mongoose.connect = (uri, options) => { assert.equal(uri, mongo.getUri()); assert.equal(options.dbName, 'isolated_paid_acceptance'); return originalConnect(uri, options); };
 const mail = []; setTestAppsScriptDispatcher(async (template, to, data) => { mail.push({template,to,data}); return {success:true}; });
 let server;
 try {
  ({httpServer:server} = await import('./server.js')); await mongoose.connection.asPromise(); assert.equal(mongoose.connection.host, '127.0.0.1'); assert.equal(mongoose.connection.name, 'isolated_paid_acceptance');
  const replicaInfo=await mongoose.connection.db.admin().command({hello:1}); assert.ok(replicaInfo.setName, 'local acceptance fixture must support transactions');
  const {User, Registration, Team, TeamInvitation, TeamJoinRequest, Hackathon} = await import('./models/index.js'); const {Session} = await import('./models/auth.js'); const {uploadProofToGridFS, deleteGridFSProof} = await import('./services/storage.js'); await Registration.init();
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const request = async (path, token, body, expected=200, method=body===undefined?'GET':'POST') => {
   const response = await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
   const result=await response.json(); assert.equal(response.status,expected,`${path}: ${JSON.stringify(result)}`); return result;
  };
  const password = 'LocalAcceptance42!';
  await User.create({id:'local-admin',email:'local-admin@example.test',name:'Local admin',role:'admin',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const admin=(await request('/auth/login',null,{email:'local-admin@example.test',password})).token;
  const students=[];
  for (const name of ['leader','member','outsider']) {
   const email=`${name}@example.test`;
   const pending=await request('/auth/register',null,{name,email,password,college:'Local QA',branch:'CS',year:'3'},201);
   await request('/auth/login',null,{email,password},401);
   const code=mail.findLast(m=>m.template==='verification_otp'&&m.to===email).data.code;
   await request('/auth/verify-email',null,{userId:pending.userId,code});
   students.push({id:pending.userId,token:(await request('/auth/login',null,{email,password})).token});
  }
  const [leader,member,outsider]=students;
  const roleTokens={};
  for(const role of ['mentor','judge']){
   const email=`qa-${role}@example.test`;
   await User.create({id:`qa-local-${role}`,email,name:`Local ${role}`,role,accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
   roleTokens[role]=(await request('/auth/login',null,{email,password})).token;
  }
  const event=await request('/hackathons',admin,{name:'ISOLATED paid acceptance',registrationStart:'2020-01-01',registrationEnd:'2099-01-01',entryType:'paid',fee:100,feeBasis:'per_participant',teamSizeMin:1,teamSizeMax:4});
  assert.equal(event.status,'draft');
  await request(`/hackathons/${event.id}/open-registration`,admin,{});
  // Build the team before event enrollment; active event registrations lock team membership.
  const team=await request('/teams',leader.token,{name:'Isolated squad'});
  const invite=await request(`/teams/${team.id}/invite`,leader.token,{receiverId:member.id});
  await request(`/teams/accept-invite/${invite.id}`,outsider.token,{},404);
  await request(`/teams/accept-invite/${invite.id}`,member.token,{});
  assert.deepEqual((await Team.findOne({id:team.id})).memberIds,[leader.id,member.id]);

  // A failure at the membership pointer, roster, or invitation status must
  // abort all three records in the acceptance transaction.
  await User.create({id:'invite-ack-leader',email:'invite-ack-leader@example.test',name:'Invite acknowledgement leader',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const inviteAckLeaderToken=(await request('/auth/login',null,{email:'invite-ack-leader@example.test',password})).token;
  const recoveryTeam=await request('/teams',inviteAckLeaderToken,{name:'Reservation recovery fixture'});
  await User.create({id:'invite-ack-user',email:'invite-ack-user@example.test',name:'Invite acknowledgement user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const inviteAckToken=(await request('/auth/login',null,{email:'invite-ack-user@example.test',password})).token;
  const inviteAck=await request(`/teams/${recoveryTeam.id}/invite`,inviteAckLeaderToken,{receiverId:'invite-ack-user'});
  const originalInvitationFindOneAndUpdate=TeamInvitation.findOneAndUpdate.bind(TeamInvitation);
  TeamInvitation.findOneAndUpdate=async function(filter,update,...args){
   const result=await originalInvitationFindOneAndUpdate(filter,update,...args);
   if(filter?.id===inviteAck.id&&update?.$set?.status==='accepted') throw new Error('simulated lost acknowledgement after invite commit');
   return result;
  };
  let inviteAckResponse;
  try {
   inviteAckResponse=await fetch(`${base}/teams/accept-invite/${inviteAck.id}`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${inviteAckToken}`},body:'{}'});
  } finally { TeamInvitation.findOneAndUpdate=originalInvitationFindOneAndUpdate; }
  assert.equal(inviteAckResponse.status,500);
  assert.equal((await TeamInvitation.findOne({id:inviteAck.id})).status,'pending');
  assert.equal((await User.findOne({id:'invite-ack-user'})).teamId,undefined);
  assert.equal((await Team.findOne({id:recoveryTeam.id})).memberIds.includes('invite-ack-user'),false);
  await request(`/teams/accept-invite/${inviteAck.id}`,inviteAckToken,{});
  await request(`/teams/accept-invite/${inviteAck.id}`,inviteAckToken,{});
  assert.equal((await TeamInvitation.findOne({id:inviteAck.id})).status,'accepted');
  assert.equal((await User.findOne({id:'invite-ack-user'})).teamId,recoveryTeam.id);
  assert.equal(await Team.countDocuments({id:recoveryTeam.id,memberIds:'invite-ack-user'}),1);

  // A lost acknowledgement after the roster add, before invite status commit,
  // must compensate both membership records and leave the invite retryable.
  await User.create({id:'team-ack-user',email:'team-ack-user@example.test',name:'Team acknowledgement user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const teamAckToken=(await request('/auth/login',null,{email:'team-ack-user@example.test',password})).token;
  const teamAckInvite=await request(`/teams/${recoveryTeam.id}/invite`,inviteAckLeaderToken,{receiverId:'team-ack-user'});
  const originalTeamFindOneAndUpdate=Team.findOneAndUpdate.bind(Team);
  Team.findOneAndUpdate=async function(filter,update,...args){
   const result=await originalTeamFindOneAndUpdate(filter,update,...args);
   if(filter?.id===recoveryTeam.id&&update?.$addToSet?.memberIds==='team-ack-user') throw new Error('simulated lost acknowledgement after roster commit');
   return result;
  };
  let teamAckResponse;
  try {
   teamAckResponse=await fetch(`${base}/teams/accept-invite/${teamAckInvite.id}`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${teamAckToken}`},body:'{}'});
  } finally { Team.findOneAndUpdate=originalTeamFindOneAndUpdate; }
  assert.equal(teamAckResponse.status,500);
  assert.equal((await TeamInvitation.findOne({id:teamAckInvite.id})).status,'pending');
  assert.equal((await User.findOne({id:'team-ack-user'})).teamId,undefined);
  assert.equal((await Team.findOne({id:recoveryTeam.id})).memberIds.includes('team-ack-user'),false);

  await User.create({id:'invite-user-ack-user',email:'invite-user-ack-user@example.test',name:'Invite user ack',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const inviteUserAckToken=(await request('/auth/login',null,{email:'invite-user-ack-user@example.test',password})).token;
  const inviteUserAck=await request(`/teams/${recoveryTeam.id}/invite`,inviteAckLeaderToken,{receiverId:'invite-user-ack-user'});
  const originalUserUpdateForInvite=User.updateOne.bind(User);
  User.updateOne=async function(filter,update,...args){
   const result=await originalUserUpdateForInvite(filter,update,...args);
   if(filter?.id==='invite-user-ack-user'&&update?.$set?.teamId===recoveryTeam.id) throw new Error('simulated lost acknowledgement after invite user claim');
   return result;
  };
  let inviteUserAckResponse;
  try { inviteUserAckResponse=await fetch(`${base}/teams/accept-invite/${inviteUserAck.id}`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${inviteUserAckToken}`},body:'{}'}); }
  finally { User.updateOne=originalUserUpdateForInvite; }
  assert.equal(inviteUserAckResponse.status,500);
  assert.equal((await TeamInvitation.findOne({id:inviteUserAck.id})).status,'pending');
  assert.equal((await User.findOne({id:'invite-user-ack-user'})).teamId,undefined);
  assert.equal((await Team.findOne({id:recoveryTeam.id})).memberIds.includes('invite-user-ack-user'),false);
  await request(`/teams/accept-invite/${inviteUserAck.id}`,inviteUserAckToken,{});

  // Team creation writes User and Team in one transaction. A model write that
  // commits inside the transaction and then throws must leave neither record.
  await User.create({id:'team-create-ack-user',email:'team-create-ack-user@example.test',name:'Team create ack user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const teamCreateAckToken=(await request('/auth/login',null,{email:'team-create-ack-user@example.test',password})).token;
  const originalTeamSave=Team.prototype.save;
  Team.prototype.save=async function(...args){
   const result=await originalTeamSave.apply(this,args);
   if(this.leaderId==='team-create-ack-user') throw new Error('simulated lost acknowledgement after team insert');
   return result;
  };
  let teamCreateAckResponse;
  try { teamCreateAckResponse=await fetch(`${base}/teams`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${teamCreateAckToken}`},body:JSON.stringify({name:'Rolled back create fixture'})}); }
  finally { Team.prototype.save=originalTeamSave; }
  assert.equal(teamCreateAckResponse.status,500);
  assert.equal((await User.findOne({id:'team-create-ack-user'})).teamId,undefined);
  assert.equal(await Team.countDocuments({leaderId:'team-create-ack-user'}),0);
  await User.create({id:'team-create-user-ack',email:'team-create-user-ack@example.test',name:'Team create user ack',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const teamCreateUserAckToken=(await request('/auth/login',null,{email:'team-create-user-ack@example.test',password})).token;
  const originalUserUpdateForCreate=User.updateOne.bind(User);
  User.updateOne=async function(filter,update,...args){
   const result=await originalUserUpdateForCreate(filter,update,...args);
   if(filter?.id==='team-create-user-ack'&&typeof update?.$set?.teamId==='string'&&update.$set.teamId.startsWith('t-')) throw new Error('simulated lost acknowledgement after user assignment');
   return result;
  };
  let teamCreateUserAckResponse;
  try { teamCreateUserAckResponse=await fetch(`${base}/teams`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${teamCreateUserAckToken}`},body:JSON.stringify({name:'User assignment ack fixture'})}); }
  finally { User.updateOne=originalUserUpdateForCreate; }
  assert.equal(teamCreateUserAckResponse.status,500);
  assert.equal((await User.findOne({id:'team-create-user-ack'})).teamId,undefined);
  assert.equal(await Team.countDocuments({leaderId:'team-create-user-ack'}),0);
  const teamCreateRetry=await request('/teams',teamCreateAckToken,{name:'Recovered create fixture'});
  assert.equal((await User.findOne({id:'team-create-ack-user'})).teamId,teamCreateRetry.id);
  assert.equal(await Team.countDocuments({leaderId:'team-create-ack-user'}),1);
  const teamCreateReplay=await request('/teams',teamCreateAckToken,{name:'Ignored duplicate retry'});
  assert.equal(teamCreateReplay.id,teamCreateRetry.id);

  // Two overlapping create requests converge on one persisted team. A retry
  // may return that team only when the user's pointer and leader roster agree.
  await User.create({id:'double-create-user',email:'double-create-user@example.test',name:'Double create user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const doubleCreateToken=(await request('/auth/login',null,{email:'double-create-user@example.test',password})).token;
  const doubleCreateResponses=await Promise.all([
   fetch(`${base}/teams`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${doubleCreateToken}`},body:JSON.stringify({name:'Create race A'})}),
   fetch(`${base}/teams`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${doubleCreateToken}`},body:JSON.stringify({name:'Create race B'})})
  ]);
  const doubleCreateBodies=await Promise.all(doubleCreateResponses.map(response=>response.json()));
  assert.ok(doubleCreateResponses.every(response=>[200,409].includes(response.status)));
  const doubleCreateUser=await User.findOne({id:'double-create-user'}).lean();
  const doubleCreatedTeams=await Team.find({leaderId:'double-create-user'}).lean();
  assert.equal(doubleCreatedTeams.length,1);
  assert.equal(doubleCreateUser.teamId,doubleCreatedTeams[0].id);
  assert.ok(doubleCreatedTeams[0].memberIds.includes('double-create-user'));
  assert.ok(doubleCreateBodies.some(body=>body.id===doubleCreateUser.teamId));

  // Direct join gets the same transaction protection and idempotent retry.
  await User.create({id:'direct-join-leader',email:'direct-join-leader@example.test',name:'Direct join leader',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const directJoinLeader=(await request('/auth/login',null,{email:'direct-join-leader@example.test',password})).token;
  const directJoinTeam=await request('/teams',directJoinLeader,{name:'Direct join recovery fixture'});
  await User.create({id:'direct-join-user-ack',email:'direct-join-user-ack@example.test',name:'Direct join user ack',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const directJoinUserAckToken=(await request('/auth/login',null,{email:'direct-join-user-ack@example.test',password})).token;
  const originalUserUpdateForJoin=User.updateOne.bind(User);
  User.updateOne=async function(filter,update,...args){
   const result=await originalUserUpdateForJoin(filter,update,...args);
   if(filter?.id==='direct-join-user-ack'&&update?.$set?.teamId===directJoinTeam.id) throw new Error('simulated lost acknowledgement after join assignment');
   return result;
  };
  let directJoinUserAckResponse;
  try { directJoinUserAckResponse=await fetch(`${base}/teams/join`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${directJoinUserAckToken}`},body:JSON.stringify({teamCode:directJoinTeam.id})}); }
  finally { User.updateOne=originalUserUpdateForJoin; }
  assert.equal(directJoinUserAckResponse.status,500);
  assert.equal((await User.findOne({id:'direct-join-user-ack'})).teamId,undefined);
  assert.equal((await Team.findOne({id:directJoinTeam.id})).memberIds.includes('direct-join-user-ack'),false);
  await User.create({id:'direct-join-ack-user',email:'direct-join-ack-user@example.test',name:'Direct join ack user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const directJoinAckToken=(await request('/auth/login',null,{email:'direct-join-ack-user@example.test',password})).token;
  const originalTeamFindOneAndUpdateForJoin=Team.findOneAndUpdate.bind(Team);
  Team.findOneAndUpdate=async function(filter,update,...args){
   const result=await originalTeamFindOneAndUpdateForJoin(filter,update,...args);
   if(filter?.id===directJoinTeam.id&&update?.$addToSet?.memberIds==='direct-join-ack-user') throw new Error('simulated lost acknowledgement after roster update');
   return result;
  };
  let directJoinAckResponse;
  try { directJoinAckResponse=await fetch(`${base}/teams/join`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${directJoinAckToken}`},body:JSON.stringify({teamCode:directJoinTeam.id})}); }
  finally { Team.findOneAndUpdate=originalTeamFindOneAndUpdateForJoin; }
  assert.equal(directJoinAckResponse.status,500);
  assert.equal((await User.findOne({id:'direct-join-ack-user'})).teamId,undefined);
  assert.equal((await Team.findOne({id:directJoinTeam.id})).memberIds.includes('direct-join-ack-user'),false);
  const directJoinRetry=await request('/teams/join',directJoinAckToken,{teamCode:directJoinTeam.id});
  assert.equal(directJoinRetry.id,directJoinTeam.id);
  const directJoinReplay=await request('/teams/join',directJoinAckToken,{teamCode:directJoinTeam.id});
  assert.equal(directJoinReplay.id,directJoinTeam.id);
  assert.equal(await Team.countDocuments({id:directJoinTeam.id,memberIds:'direct-join-ack-user'}),1);

  // Two direct joiners contend for one final slot (the unlocked-team default
  // cap is four); only one roster update and its User pointer can commit.
  await User.create([
   {id:'direct-slot-1',email:'direct-slot-1@example.test',name:'Direct slot 1',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)},
   {id:'direct-slot-2',email:'direct-slot-2@example.test',name:'Direct slot 2',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)}
  ]);
  const directSlotTokens=[];
  for(const email of ['direct-slot-1@example.test','direct-slot-2@example.test']) directSlotTokens.push((await request('/auth/login',null,{email,password})).token);
  const fullTeam=await Team.create({id:'direct-final-slot-team',name:'Direct join final slot',leaderId:'direct-join-leader',memberIds:['direct-join-leader','preexisting-a','preexisting-b']});
  const directSlotResponses=await Promise.all(directSlotTokens.map(token=>fetch(`${base}/teams/join`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify({teamCode:fullTeam.id})})));
  assert.deepEqual(directSlotResponses.map(response=>response.status).sort(),[200,409]);
  const directSlotAfter=await Team.findOne({id:fullTeam.id}).lean(); assert.equal(directSlotAfter.memberIds.length,4);
  assert.equal(await Team.countDocuments({id:fullTeam.id,memberIds:{$in:['direct-slot-1','direct-slot-2']}}),1);
  for(const id of ['direct-slot-1','direct-slot-2']){
   const slotUser=await User.findOne({id}).lean();
   if(directSlotAfter.memberIds.includes(id)) assert.equal(slotUser.teamId,fullTeam.id);
   else assert.equal(slotUser.teamId,undefined);
  }

  // Team creation and joining compete through the same User transaction; the
  // winner's User pointer and target Team roster must agree exactly.
  await User.create({id:'create-join-race-user',email:'create-join-race-user@example.test',name:'Create join race user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const createJoinRaceToken=(await request('/auth/login',null,{email:'create-join-race-user@example.test',password})).token;
  const createJoinRaceResponses=await Promise.all([
   fetch(`${base}/teams`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${createJoinRaceToken}`},body:JSON.stringify({name:'Create join race new team'})}),
   fetch(`${base}/teams/join`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${createJoinRaceToken}`},body:JSON.stringify({teamCode:directJoinTeam.id})})
  ]);
  assert.equal(createJoinRaceResponses.filter(response=>response.status===200).length,1);
  assert.ok(createJoinRaceResponses.every(response=>[200,403,409].includes(response.status)));
  const createJoinRaceUser=await User.findOne({id:'create-join-race-user'}).lean();
  assert.equal(await Team.countDocuments({memberIds:'create-join-race-user'}),1);
  assert.ok(await Team.exists({id:createJoinRaceUser.teamId,memberIds:'create-join-race-user'}));
  await User.create({id:'stale-invitee',email:'stale-invitee@example.test',name:'Stale invitee',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const staleInvitee=(await request('/auth/login',null,{email:'stale-invitee@example.test',password})).token;
  const staleInvite=await request(`/teams/${team.id}/invite`,leader.token,{receiverId:'stale-invitee'});
  await Team.create({id:'stale-invitee-other-team',name:'Existing squad fixture',leaderId:'stale-invitee',memberIds:['stale-invitee']});
  await User.updateOne({id:'stale-invitee'},{$set:{teamId:'stale-invitee-other-team'}});
  await request(`/teams/accept-invite/${staleInvite.id}`,staleInvitee,{},409);
  assert.equal((await Team.findOne({id:'stale-invitee-other-team'})).memberIds.includes('stale-invitee'),true);
  assert.equal((await Team.findOne({id:team.id})).memberIds.includes('stale-invitee'),false);
  assert.equal((await User.findOne({id:'stale-invitee'})).teamId,'stale-invitee-other-team');
  assert.equal((await TeamInvitation.findOne({id:staleInvite.id})).status,'pending');
  const raceAccounts=[];
  for(const name of ['race-leader-a','race-leader-b','race-invitee']){
   const email=`${name}@example.test`;
   await User.create({id:name,email,name,role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
   raceAccounts.push({id:name,token:(await request('/auth/login',null,{email,password})).token});
  }
  const [raceLeaderA,raceLeaderB,raceInvitee]=raceAccounts;
  const raceTeamA=await request('/teams',raceLeaderA.token,{name:'Concurrent invite squad A'});
  const raceTeamB=await request('/teams',raceLeaderB.token,{name:'Concurrent invite squad B'});
  const [raceInviteA,raceInviteB]=await Promise.all([
   request(`/teams/${raceTeamA.id}/invite`,raceLeaderA.token,{receiverId:raceInvitee.id}),
   request(`/teams/${raceTeamB.id}/invite`,raceLeaderB.token,{receiverId:raceInvitee.id})
  ]);
  const raceResponses=await Promise.all([raceInviteA,raceInviteB].map(invite=>fetch(`${base}/teams/accept-invite/${invite.id}`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${raceInvitee.token}`},body:'{}'})));
  assert.deepEqual(raceResponses.map(response=>response.status).sort(),[200,409]);
  const raceUser=await User.findOne({id:raceInvitee.id}); assert.ok([raceTeamA.id,raceTeamB.id].includes(raceUser.teamId));
  const raceMemberships=await Team.countDocuments({id:{$in:[raceTeamA.id,raceTeamB.id]},memberIds:raceInvitee.id}); assert.equal(raceMemberships,1);
  assert.equal(await TeamInvitation.countDocuments({receiverId:raceInvitee.id,status:'accepted'}),1);
  await User.create({id:'registered-invitee',email:'registered-invitee@example.test',name:'Registered invitee',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const registeredInvitee=(await request('/auth/login',null,{email:'registered-invitee@example.test',password})).token;
  const registrationInvite=await request(`/teams/${team.id}/invite`,leader.token,{receiverId:'registered-invitee'});
  await Registration.create({id:'stale-invite-registration',hackathonId:event.id,userId:'registered-invitee',status:'registered'});
  await request(`/teams/accept-invite/${registrationInvite.id}`,registeredInvitee,{},409);
  assert.equal((await User.findOne({id:'registered-invitee'})).teamId,undefined);
  assert.equal((await Team.findOne({id:team.id})).memberIds.includes('registered-invitee'),false);
  assert.equal((await TeamInvitation.findOne({id:registrationInvite.id})).status,'pending');

  // A single invite cannot be consumed twice by overlapping HTTP requests.
  await User.create({id:'same-invite-leader',email:'same-invite-leader@example.test',name:'Same invite leader',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const sameInviteLeader=(await request('/auth/login',null,{email:'same-invite-leader@example.test',password})).token;
  await User.create({id:'same-invitee',email:'same-invitee@example.test',name:'Same invitee',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const sameInvitee=(await request('/auth/login',null,{email:'same-invitee@example.test',password})).token;
  const sameInviteTeam=await request('/teams',sameInviteLeader,{name:'Same invite race squad'});
  const sameInvite=await request(`/teams/${sameInviteTeam.id}/invite`,sameInviteLeader,{receiverId:'same-invitee'});
  const sameInviteResponses=await Promise.all([sameInvite,sameInvite].map(()=>fetch(`${base}/teams/accept-invite/${sameInvite.id}`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${sameInvitee}`},body:'{}'})));
  assert.equal(sameInviteResponses.filter(response=>response.status===200).length,1);
  assert.ok(sameInviteResponses.every(response=>[200,404,409].includes(response.status)));
  assert.equal((await User.findOne({id:'same-invitee'})).teamId,sameInviteTeam.id);
  assert.equal(await Team.countDocuments({id:sameInviteTeam.id,memberIds:'same-invitee'}),1);
  assert.equal((await TeamInvitation.findOne({id:sameInvite.id})).status,'accepted');
  await User.create({id:'join-request-user',email:'join-request-user@example.test',name:'Join request user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const joinRequestUser=(await request('/auth/login',null,{email:'join-request-user@example.test',password})).token;
  const joinRequest=await request(`/teams/${sameInviteTeam.id}/request`,joinRequestUser,{});
  await request(`/teams/requests/${joinRequest.id}/accept`,sameInviteLeader,{});
  assert.equal((await User.findOne({id:'join-request-user'})).teamId,sameInviteTeam.id);
  assert.equal(await Team.countDocuments({id:sameInviteTeam.id,memberIds:'join-request-user'}),1);
  assert.equal((await TeamJoinRequest.findOne({id:joinRequest.id})).status,'approved');
  await request(`/teams/requests/${joinRequest.id}/accept`,sameInviteLeader,{});
  assert.equal(await Team.countDocuments({id:sameInviteTeam.id,memberIds:'join-request-user'}),1);
  await request(`/teams/requests/${joinRequest.id}/anything`,sameInviteLeader,{},400);

  // Join-request approval commits User, Team and request together. A write
  // that commits inside the transaction then throws must leave all three
  // unchanged; retry then succeeds and a replay remains idempotent.
  const makeApprovalFixture=async(label)=>{
   const leaderId=`approval-${label}-leader`, userId=`approval-${label}-user`;
   const leaderEmail=`${leaderId}@example.test`, userEmail=`${userId}@example.test`;
   await User.create([
    {id:leaderId,email:leaderEmail,name:leaderId,role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)},
    {id:userId,email:userEmail,name:userId,role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)}
   ]);
   const leaderToken=(await request('/auth/login',null,{email:leaderEmail,password})).token;
   const userToken=(await request('/auth/login',null,{email:userEmail,password})).token;
   const approvalTeam=await request('/teams',leaderToken,{name:`Approval recovery ${label}`});
   const approvalRequest=await request(`/teams/${approvalTeam.id}/request`,userToken,{});
   return {leaderId,userId,leaderToken,userToken,team:approvalTeam,request:approvalRequest};
  };
  for(const failurePoint of ['user','team','request']){
   const fixture=await makeApprovalFixture(failurePoint);
   const originals={
    userUpdate:User.updateOne.bind(User),
    teamUpdate:Team.findOneAndUpdate.bind(Team),
    requestUpdate:TeamJoinRequest.findOneAndUpdate.bind(TeamJoinRequest)
   };
   if(failurePoint==='user') User.updateOne=async function(filter,update,...args){
    const result=await originals.userUpdate(filter,update,...args);
    if(filter?.id===fixture.userId&&update?.$set?.teamId===fixture.team.id) throw new Error('simulated lost acknowledgement after user claim');
    return result;
   };
   if(failurePoint==='team') Team.findOneAndUpdate=async function(filter,update,...args){
    const result=await originals.teamUpdate(filter,update,...args);
    if(filter?.id===fixture.team.id&&update?.$addToSet?.memberIds===fixture.userId) throw new Error('simulated lost acknowledgement after roster add');
    return result;
   };
   if(failurePoint==='request') TeamJoinRequest.findOneAndUpdate=async function(filter,update,...args){
    const result=await originals.requestUpdate(filter,update,...args);
    if(filter?.id===fixture.request.id&&update?.$set?.status==='approved') throw new Error('simulated lost acknowledgement after approval');
    return result;
   };
   let failedApproval;
   try {
    failedApproval=await fetch(`${base}/teams/requests/${fixture.request.id}/accept`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${fixture.leaderToken}`},body:'{}'});
   } finally {
    User.updateOne=originals.userUpdate; Team.findOneAndUpdate=originals.teamUpdate; TeamJoinRequest.findOneAndUpdate=originals.requestUpdate;
   }
   assert.equal(failedApproval.status,500,`${failurePoint} acknowledgement failure should abort the transaction`);
   assert.equal((await TeamJoinRequest.findOne({id:fixture.request.id})).status,'pending');
   assert.equal((await User.findOne({id:fixture.userId})).teamId,undefined);
   assert.equal((await Team.findOne({id:fixture.team.id})).memberIds.includes(fixture.userId),false);
   await request(`/teams/requests/${fixture.request.id}/accept`,fixture.leaderToken,{});
   await request(`/teams/requests/${fixture.request.id}/accept`,fixture.leaderToken,{});
   assert.equal((await TeamJoinRequest.findOne({id:fixture.request.id})).status,'approved');
   assert.equal((await User.findOne({id:fixture.userId})).teamId,fixture.team.id);
   assert.equal(await Team.countDocuments({id:fixture.team.id,memberIds:fixture.userId}),1);
  }

  // Concurrent approvals of the same request have one persisted membership
  // and converge to an approved state regardless of which response wins.
  const approvalRace=await makeApprovalFixture('same-request-race');
  const sameApprovalResponses=await Promise.all([approvalRace,approvalRace].map(()=>fetch(`${base}/teams/requests/${approvalRace.request.id}/accept`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${approvalRace.leaderToken}`},body:'{}'})));
  assert.ok(sameApprovalResponses.every(response=>[200,409].includes(response.status)));
  assert.ok(sameApprovalResponses.some(response=>response.status===200));
  assert.equal((await TeamJoinRequest.findOne({id:approvalRace.request.id})).status,'approved');
  assert.equal((await User.findOne({id:approvalRace.userId})).teamId,approvalRace.team.id);
  assert.equal(await Team.countDocuments({id:approvalRace.team.id,memberIds:approvalRace.userId}),1);

  // Two teams cannot accept the same student concurrently. The losing request
  // remains pending and the User pointer matches the single winning roster.
  const crossApprovalUserId='approval-cross-team-user';
  await User.create({id:crossApprovalUserId,email:`${crossApprovalUserId}@example.test`,name:crossApprovalUserId,role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const crossApprovalToken=(await request('/auth/login',null,{email:`${crossApprovalUserId}@example.test`,password})).token;
  const crossApprovalA=await makeApprovalFixture('cross-a');
  const crossApprovalB=await makeApprovalFixture('cross-b');
  const crossRequestA=await request(`/teams/${crossApprovalA.team.id}/request`,crossApprovalToken,{});
  const crossRequestB=await request(`/teams/${crossApprovalB.team.id}/request`,crossApprovalToken,{});
  const crossApprovalResponses=await Promise.all([
   fetch(`${base}/teams/requests/${crossRequestA.id}/accept`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${crossApprovalA.leaderToken}`},body:'{}'}),
   fetch(`${base}/teams/requests/${crossRequestB.id}/accept`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${crossApprovalB.leaderToken}`},body:'{}'})
  ]);
  assert.equal(crossApprovalResponses.filter(response=>response.status===200).length,1);
  const crossApprovalUser=await User.findOne({id:crossApprovalUserId}).lean();
  assert.equal(await Team.countDocuments({memberIds:crossApprovalUserId}),1);
  assert.ok(await Team.exists({id:crossApprovalUser.teamId,memberIds:crossApprovalUserId}));
  assert.equal(await TeamJoinRequest.countDocuments({id:{$in:[crossRequestA.id,crossRequestB.id]},status:'approved'}),1);
  const crossStateA=await TeamJoinRequest.findOne({id:crossRequestA.id}).lean();
  const crossStateB=await TeamJoinRequest.findOne({id:crossRequestB.id}).lean();
  const losingCrossRequestId=crossStateA.status==='approved'?crossRequestB.id:crossRequestA.id;
  await request(`/teams/requests/${losingCrossRequestId}/accept`,crossStateA.status==='approved'?crossApprovalB.leaderToken:crossApprovalA.leaderToken,{},400);

  // Two approvals contend for the final unlocked-team slot. Exactly one
  // request becomes approved and the losing request/user remain unchanged.
  await User.create([
   {id:'approval-slot-leader',email:'approval-slot-leader@example.test',name:'Approval slot leader',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)},
   {id:'approval-slot-a',email:'approval-slot-a@example.test',name:'Approval slot A',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)},
   {id:'approval-slot-b',email:'approval-slot-b@example.test',name:'Approval slot B',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)}
  ]);
  const approvalSlotLeader=(await request('/auth/login',null,{email:'approval-slot-leader@example.test',password})).token;
  const approvalSlotTeam=await request('/teams',approvalSlotLeader,{name:'Approval final slot'});
  await Team.updateOne({id:approvalSlotTeam.id},{$addToSet:{memberIds:{$each:['approval-seed-a','approval-seed-b']}}});
  const approvalSlotTokens=[];
  for(const email of ['approval-slot-a@example.test','approval-slot-b@example.test']) approvalSlotTokens.push((await request('/auth/login',null,{email,password})).token);
  const approvalSlotRequests=await Promise.all(approvalSlotTokens.map(token=>request(`/teams/${approvalSlotTeam.id}/request`,token,{})));
  const approvalSlotResponses=await Promise.all(approvalSlotRequests.map(item=>fetch(`${base}/teams/requests/${item.id}/accept`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${approvalSlotLeader}`},body:'{}'})));
  assert.equal(approvalSlotResponses.filter(response=>response.status===200).length,1);
  const approvalSlotAfter=await Team.findOne({id:approvalSlotTeam.id}).lean(); assert.equal(approvalSlotAfter.memberIds.length,4);
  assert.equal(await TeamJoinRequest.countDocuments({id:{$in:approvalSlotRequests.map(item=>item.id)},status:'approved'}),1);

  // A registration created after the request blocks approval without leaving
  // a User pointer or a falsely approved request.
  const registeredApproval=await makeApprovalFixture('active-registration');
  await Registration.create({id:'approval-active-registration',hackathonId:'approval-active-event',userId:registeredApproval.userId,status:'registered'});
  await request(`/teams/requests/${registeredApproval.request.id}/accept`,registeredApproval.leaderToken,{},403);
  assert.equal((await TeamJoinRequest.findOne({id:registeredApproval.request.id})).status,'pending');
  assert.equal((await User.findOne({id:registeredApproval.userId})).teamId,undefined);
  assert.equal((await Team.findOne({id:registeredApproval.team.id})).memberIds.includes(registeredApproval.userId),false);

  // Membership cooldown and a newly locked roster invalidate an older pending
  // join request without changing its status or assigning the user.
  const cooldownApproval=await makeApprovalFixture('cooldown');
  await User.updateOne({id:cooldownApproval.userId},{$set:{teamLeaveCooldownUntil:new Date(Date.now()+60_000)}});
  await request(`/teams/requests/${cooldownApproval.request.id}/accept`,cooldownApproval.leaderToken,{},403);
  assert.equal((await TeamJoinRequest.findOne({id:cooldownApproval.request.id})).status,'pending');
  assert.equal((await User.findOne({id:cooldownApproval.userId})).teamId,undefined);

  const lockedApproval=await makeApprovalFixture('locked-team');
  await Team.updateOne({id:lockedApproval.team.id},{$set:{isLocked:true}});
  await request(`/teams/requests/${lockedApproval.request.id}/accept`,lockedApproval.leaderToken,{},403);
  assert.equal((await TeamJoinRequest.findOne({id:lockedApproval.request.id})).status,'pending');
  assert.equal((await User.findOne({id:lockedApproval.userId})).teamId,undefined);

  // Two invitees racing for the final slot cannot overfill the squad.
  await Hackathon.create({id:'capacity-event',name:'Capacity race fixture',teamSizeMax:2,status:'registration_open',registrationStart:new Date('2020-01-01'),registrationEnd:new Date('2099-01-01')});
  await User.create([
   {id:'capacity-leader',email:'capacity-leader@example.test',name:'Capacity leader',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)},
   {id:'capacity-user-a',email:'capacity-user-a@example.test',name:'Capacity user A',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)},
   {id:'capacity-user-b',email:'capacity-user-b@example.test',name:'Capacity user B',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)}
  ]);
  const capacityTeam=await Team.create({id:'capacity-race-team',name:'One slot only',leaderId:'capacity-leader',memberIds:['capacity-leader'],hackathonId:'capacity-event'});
  const capacityInvites=await TeamInvitation.create([
   {id:'capacity-invite-a',teamId:capacityTeam.id,senderId:'capacity-leader',receiverId:'capacity-user-a',status:'pending'},
   {id:'capacity-invite-b',teamId:capacityTeam.id,senderId:'capacity-leader',receiverId:'capacity-user-b',status:'pending'}
  ]);
  const capacityTokens=[];
  for (const email of ['capacity-user-a@example.test','capacity-user-b@example.test']) capacityTokens.push((await request('/auth/login',null,{email,password})).token);
  const capacityResponses=await Promise.all(capacityInvites.map((invite,index)=>fetch(`${base}/teams/accept-invite/${invite.id}`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${capacityTokens[index]}`},body:'{}'})));
  assert.deepEqual(capacityResponses.map(response=>response.status).sort(),[200,409]);
  const capacityAfter=await Team.findOne({id:capacityTeam.id}).lean(); assert.equal(capacityAfter.memberIds.length,2);
  assert.equal(await Team.countDocuments({id:capacityTeam.id,memberIds:{$in:['capacity-user-a','capacity-user-b']}}),1);
  assert.equal(await TeamInvitation.countDocuments({id:{$in:capacityInvites.map(invite=>invite.id)},status:'accepted'}),1);

  // A transaction delayed after claiming the user cannot override a concurrent
  // invite cancellation; the transaction retry observes the terminal state.
  await User.create([
   {id:'revoke-invite-leader',email:'revoke-invite-leader@example.test',name:'Revoke leader',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)},
   {id:'revoke-invite-user',email:'revoke-invite-user@example.test',name:'Revoke user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)}
  ]);
  const revokeLeader=(await request('/auth/login',null,{email:'revoke-invite-leader@example.test',password})).token;
  const revokeUser=(await request('/auth/login',null,{email:'revoke-invite-user@example.test',password})).token;
  const revokeTeam=await request('/teams',revokeLeader,{name:'Revocation race'});
  const revokeInvite=await request(`/teams/${revokeTeam.id}/invite`,revokeLeader,{receiverId:'revoke-invite-user'});
  const originalUserUpdateForRevocation=User.updateOne.bind(User);
  let releaseInviteClaim, markInviteClaim;
  const inviteClaimGate=new Promise(resolve=>{releaseInviteClaim=resolve;});
  const inviteClaimEntered=new Promise(resolve=>{markInviteClaim=resolve;});
  let pausedInviteClaim=false;
  User.updateOne=async function(filter,update,...args){
   const result=await originalUserUpdateForRevocation(filter,update,...args);
   if(!pausedInviteClaim&&filter?.id==='revoke-invite-user'&&update?.$set?.teamId===revokeTeam.id){pausedInviteClaim=true;markInviteClaim();await inviteClaimGate;}
   return result;
  };
  let revokeAcceptPromise;
  try {
   revokeAcceptPromise=fetch(`${base}/teams/accept-invite/${revokeInvite.id}`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${revokeUser}`},body:'{}'});
   await inviteClaimEntered;
   await TeamInvitation.updateOne({id:revokeInvite.id,status:'pending'},{$set:{status:'cancelled'}});
   releaseInviteClaim();
  } finally { releaseInviteClaim(); User.updateOne=originalUserUpdateForRevocation; }
  assert.equal((await revokeAcceptPromise).status,409);
  assert.equal((await TeamInvitation.findOne({id:revokeInvite.id})).status,'cancelled');
  assert.equal((await User.findOne({id:'revoke-invite-user'})).teamId,undefined);
  assert.equal((await Team.findOne({id:revokeTeam.id})).memberIds.includes('revoke-invite-user'),false);

  // A roster locked after invite creation invalidates acceptance.
  await User.create([
   {id:'locked-invite-leader',email:'locked-invite-leader@example.test',name:'Locked leader',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)},
   {id:'locked-invite-user',email:'locked-invite-user@example.test',name:'Locked user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)}
  ]);
  const lockedInviteLeader=(await request('/auth/login',null,{email:'locked-invite-leader@example.test',password})).token;
  const lockedInviteUser=(await request('/auth/login',null,{email:'locked-invite-user@example.test',password})).token;
  const lockedInviteTeam=await request('/teams',lockedInviteLeader,{name:'Locked invite roster'});
  const lockedInvite=await request(`/teams/${lockedInviteTeam.id}/invite`,lockedInviteLeader,{receiverId:'locked-invite-user'});
  await Team.updateOne({id:lockedInviteTeam.id},{$set:{isLocked:true}});
  await request(`/teams/accept-invite/${lockedInvite.id}`,lockedInviteUser,{},403);
  assert.equal((await TeamInvitation.findOne({id:lockedInvite.id})).status,'pending');
  assert.equal((await User.findOne({id:'locked-invite-user'})).teamId,undefined);

  // An invite accepted after a later departure cooldown is not eligible.
  await User.create([
   {id:'cooldown-invite-leader',email:'cooldown-invite-leader@example.test',name:'Cooldown leader',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)},
   {id:'cooldown-invite-user',email:'cooldown-invite-user@example.test',name:'Cooldown user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)}
  ]);
  const cooldownInviteLeader=(await request('/auth/login',null,{email:'cooldown-invite-leader@example.test',password})).token;
  const cooldownInviteUser=(await request('/auth/login',null,{email:'cooldown-invite-user@example.test',password})).token;
  const cooldownInviteTeam=await request('/teams',cooldownInviteLeader,{name:'Cooldown invite'});
  const cooldownInvite=await request(`/teams/${cooldownInviteTeam.id}/invite`,cooldownInviteLeader,{receiverId:'cooldown-invite-user'});
  await User.updateOne({id:'cooldown-invite-user'},{$set:{teamLeaveCooldownUntil:new Date(Date.now()+60_000)}});
  await request(`/teams/accept-invite/${cooldownInvite.id}`,cooldownInviteUser,{},403);
  assert.equal((await TeamInvitation.findOne({id:cooldownInvite.id})).status,'pending');
  assert.equal((await User.findOne({id:'cooldown-invite-user'})).teamId,undefined);

  // Transaction support is mandatory: an unavailable transaction fails closed.
  await User.create([
   {id:'unsupported-invite-leader',email:'unsupported-invite-leader@example.test',name:'Unsupported leader',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)},
   {id:'unsupported-invite-user',email:'unsupported-invite-user@example.test',name:'Unsupported user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)}
  ]);
  const unsupportedInviteLeader=(await request('/auth/login',null,{email:'unsupported-invite-leader@example.test',password})).token;
  const unsupportedInviteUser=(await request('/auth/login',null,{email:'unsupported-invite-user@example.test',password})).token;
  const unsupportedInviteTeam=await request('/teams',unsupportedInviteLeader,{name:'Unsupported invite transaction'});
  const unsupportedInvite=await request(`/teams/${unsupportedInviteTeam.id}/invite`,unsupportedInviteLeader,{receiverId:'unsupported-invite-user'});
  const originalTransaction=mongoose.connection.transaction.bind(mongoose.connection);
  mongoose.connection.transaction=async()=>{const error=new Error('Transaction numbers are only allowed on a replica set member or mongos');error.code=20;throw error;};
  let unsupportedInviteResponse;
  try { unsupportedInviteResponse=await fetch(`${base}/teams/accept-invite/${unsupportedInvite.id}`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${unsupportedInviteUser}`},body:'{}'}); }
  finally { mongoose.connection.transaction=originalTransaction; }
  assert.equal(unsupportedInviteResponse.status,503);
  assert.equal((await TeamInvitation.findOne({id:unsupportedInvite.id})).status,'pending');
  assert.equal((await User.findOne({id:'unsupported-invite-user'})).teamId,undefined);
  assert.equal((await Team.findOne({id:unsupportedInviteTeam.id})).memberIds.includes('unsupported-invite-user'),false);

  // Explicit terminal invite states cannot be replayed; the model has no time-based expiresAt field.
  const replayUserId='invite-replay-user';
  await User.create({id:replayUserId,email:'invite-replay-user@example.test',name:'Replay user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const replayToken=(await request('/auth/login',null,{email:'invite-replay-user@example.test',password})).token;
  const replayInvites=[];
  for (const status of ['rejected','cancelled','expired']) replayInvites.push(await TeamInvitation.create({id:`replay-${status}`,teamId:capacityTeam.id,senderId:'capacity-leader',receiverId:replayUserId,status}));
  for (const invite of replayInvites) await request(`/teams/accept-invite/${invite.id}`,replayToken,{},404);
  assert.equal((await User.findOne({id:replayUserId})).teamId,undefined);
  assert.equal((await Team.findOne({id:capacityTeam.id})).memberIds.includes(replayUserId),false);

  // An active registration blocks acceptance regardless of whether it predates or follows the invitation.
  await User.create({id:'pre-registered-invitee',email:'pre-registered-invitee@example.test',name:'Pre-registered invitee',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const preRegisteredToken=(await request('/auth/login',null,{email:'pre-registered-invitee@example.test',password})).token;
  await Registration.create({id:'preexisting-active-registration',hackathonId:'older-event',userId:'pre-registered-invitee',status:'registered'});
  const preRegisteredInvite=await TeamInvitation.create({id:'preexisting-registration-invite',teamId:capacityTeam.id,senderId:'capacity-leader',receiverId:'pre-registered-invitee',status:'pending'});
  await request(`/teams/accept-invite/${preRegisteredInvite.id}`,preRegisteredToken,{},409);
  assert.equal((await User.findOne({id:'pre-registered-invitee'})).teamId,undefined);
  assert.equal((await TeamInvitation.findOne({id:preRegisteredInvite.id})).status,'pending');

  // A solo registration already in flight and an invite must serialize on the same user record.
  await Hackathon.create({id:'registration-race-event',name:'Registration race fixture',status:'registration_open',registrationStart:new Date('2020-01-01'),registrationEnd:new Date('2099-01-01'),entryType:'free'});
  const raceMembershipTeam=await Team.create({id:'race-membership-team',name:'Open race target squad',leaderId:'capacity-leader',memberIds:['capacity-leader']});
  await User.create({id:'registration-race-user',email:'registration-race-user@example.test',name:'Registration race user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const registrationRaceToken=(await request('/auth/login',null,{email:'registration-race-user@example.test',password})).token;
  const registrationRaceInvite=await TeamInvitation.create({id:'registration-race-invite',teamId:raceMembershipTeam.id,senderId:'capacity-leader',receiverId:'registration-race-user',status:'pending'});
  const originalRegistrationSave=Registration.prototype.save;
  let releaseRegistrationSave;
  let markRegistrationSaveEntered;
  const registrationSaveEntered=new Promise(resolve=>{markRegistrationSaveEntered=resolve;});
  const registrationSaveGate=new Promise(resolve=>{releaseRegistrationSave=resolve;});
  Registration.prototype.save=async function(...args){
   if(this.userId==='registration-race-user'&&this.hackathonId==='registration-race-event') { markRegistrationSaveEntered(); await registrationSaveGate; }
   return originalRegistrationSave.apply(this,args);
  };
  let registrationRacePromise;
  let registrationRaceInvitePromise;
  try {
   registrationRacePromise=fetch(`${base}/hackathons/registration-race-event/register`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${registrationRaceToken}`},body:JSON.stringify({type:'solo'})});
   await registrationSaveEntered;
   registrationRaceInvitePromise=request(`/teams/accept-invite/${registrationRaceInvite.id}`,registrationRaceToken,{},409);
   releaseRegistrationSave();
  } finally {
   releaseRegistrationSave(); Registration.prototype.save=originalRegistrationSave;
  }
  await registrationRaceInvitePromise;
  const registrationRaceResponse=await registrationRacePromise;
  assert.equal(registrationRaceResponse.status,200);
  assert.equal((await User.findOne({id:'registration-race-user'})).teamId,undefined);
  assert.equal((await TeamInvitation.findOne({id:registrationRaceInvite.id})).status,'pending');

  // A direct join racing an invite loses the same conditional user membership reservation.
  await User.create({id:'cross-route-race-user',email:'cross-route-race-user@example.test',name:'Cross route race user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const crossRouteToken=(await request('/auth/login',null,{email:'cross-route-race-user@example.test',password})).token;
  const crossRouteInvite=await TeamInvitation.create({id:'cross-route-race-invite',teamId:raceMembershipTeam.id,senderId:'capacity-leader',receiverId:'cross-route-race-user',status:'pending'});
  const competingTeam=await Team.create({id:'cross-route-competing-team',name:'Competing direct join team',leaderId:'capacity-leader',memberIds:['capacity-leader']});
  const originalUserUpdate=User.updateOne.bind(User);
  let releaseDirectJoinReservation;
  let markDirectJoinReservationEntered;
  const directJoinReservationEntered=new Promise(resolve=>{markDirectJoinReservationEntered=resolve;});
  const directJoinReservationGate=new Promise(resolve=>{releaseDirectJoinReservation=resolve;});
  User.updateOne=async function(filter,update,...args){
   if(filter?.id==='cross-route-race-user'&&update?.$set?.teamId===competingTeam.id) { markDirectJoinReservationEntered(); await directJoinReservationGate; }
   return originalUserUpdate(filter,update,...args);
  };
  let crossRouteAcceptPromise;
  let competingJoinPromise;
  try {
   competingJoinPromise=fetch(`${base}/teams/join`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${crossRouteToken}`},body:JSON.stringify({teamCode:competingTeam.id})});
   await directJoinReservationEntered;
   crossRouteAcceptPromise=fetch(`${base}/teams/accept-invite/${crossRouteInvite.id}`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${crossRouteToken}`},body:'{}'});
   assert.equal((await crossRouteAcceptPromise).status,200);
  } finally {
   releaseDirectJoinReservation(); User.updateOne=originalUserUpdate;
  }
  assert.equal((await competingJoinPromise).status,409);
  assert.equal(await Team.countDocuments({memberIds:'cross-route-race-user'}),1);
  assert.equal((await User.findOne({id:'cross-route-race-user'})).teamId,raceMembershipTeam.id);

  // If registration reserves the user first, invitation acceptance cannot pass its stale pre-check.
  await User.create({id:'registration-wins-user',email:'registration-wins-user@example.test',name:'Registration wins user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const registrationWinsToken=(await request('/auth/login',null,{email:'registration-wins-user@example.test',password})).token;
  const registrationWinsInvite=await TeamInvitation.create({id:'registration-wins-invite',teamId:raceMembershipTeam.id,senderId:'capacity-leader',receiverId:'registration-wins-user',status:'pending'});
  const originalRegistrationSaveForRace=Registration.prototype.save;
  let releaseRegistrationSaveForRace;
  let markRegistrationSaveEnteredForRace;
  const registrationSaveEnteredForRace=new Promise(resolve=>{markRegistrationSaveEnteredForRace=resolve;});
  const registrationSaveGateForRace=new Promise(resolve=>{releaseRegistrationSaveForRace=resolve;});
  Registration.prototype.save=async function(...args){
   if(this.userId==='registration-wins-user'&&this.hackathonId==='registration-race-event') { markRegistrationSaveEnteredForRace(); await registrationSaveGateForRace; }
   return originalRegistrationSaveForRace.apply(this,args);
  };
  let registrationWinsPromise;
  let registrationWinsInvitePromise;
  try {
   registrationWinsPromise=fetch(`${base}/hackathons/registration-race-event/register`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${registrationWinsToken}`},body:JSON.stringify({type:'solo'})});
   await registrationSaveEnteredForRace;
   registrationWinsInvitePromise=request(`/teams/accept-invite/${registrationWinsInvite.id}`,registrationWinsToken,{},409);
   releaseRegistrationSaveForRace();
  } finally {
   releaseRegistrationSaveForRace(); Registration.prototype.save=originalRegistrationSaveForRace;
  }
  await registrationWinsInvitePromise;
  assert.equal((await registrationWinsPromise).status,200);
  assert.equal((await User.findOne({id:'registration-wins-user'})).teamId,undefined);
  assert.equal((await TeamInvitation.findOne({id:registrationWinsInvite.id})).status,'pending');

  // Expire the lease inside the transaction while the registration save is
  // delayed. The final owner/expiry fence must abort both writes; a fresh
  // request can then acquire a new lease and complete.
  await User.create({id:'lease-expiry-user',email:'lease-expiry-user@example.test',name:'Lease expiry user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const leaseExpiryToken=(await request('/auth/login',null,{email:'lease-expiry-user@example.test',password})).token;
  const originalSaveForExpiry=Registration.prototype.save;
  Registration.prototype.save=async function(...args){
   if(this.userId==='lease-expiry-user'&&this.hackathonId==='registration-race-event'){
    const session=args[0]?.session; assert.ok(session, 'solo registration must save inside its lease transaction');
    const lease=await User.findOne({id:'lease-expiry-user'}).session(session).lean();
    await User.updateOne({id:'lease-expiry-user',activeRegistrationReservationId:lease.activeRegistrationReservationId},{$set:{activeRegistrationReservationExpiresAt:new Date(Date.now()-1000)}},{session});
   }
   return originalSaveForExpiry.apply(this,args);
  };
  let expiredLeaseResponse;
  try {
   expiredLeaseResponse=await fetch(`${base}/hackathons/registration-race-event/register`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${leaseExpiryToken}`},body:JSON.stringify({type:'solo'})});
  } finally { Registration.prototype.save=originalSaveForExpiry; }
  assert.equal(expiredLeaseResponse.status,409);
  assert.equal(await Registration.countDocuments({hackathonId:'registration-race-event',userId:'lease-expiry-user'}),0);
  const expiredLeaseUser=await User.findOne({id:'lease-expiry-user'}).lean();
  assert.equal(expiredLeaseUser.activeRegistrationReservationId,undefined);
  assert.equal(expiredLeaseUser.activeRegistrationReservationExpiresAt,undefined);

  // A prior owner's token-scoped cleanup cannot clear a replacement owner.
  const replacementLeaseResponse=await fetch(`${base}/hackathons/registration-race-event/register`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${leaseExpiryToken}`},body:JSON.stringify({type:'solo'})});
  assert.equal(replacementLeaseResponse.status,200);
  await User.updateOne({id:'lease-expiry-user'},{$set:{activeRegistrationReservationId:'replacement-lease-owner',activeRegistrationReservationExpiresAt:new Date(Date.now()+120000)}});
  await User.updateOne({id:'lease-expiry-user',activeRegistrationReservationId:'old-lease-owner'},{$unset:{activeRegistrationReservationId:1,activeRegistrationReservationExpiresAt:1}});
  const replacementLeaseUser=await User.findOne({id:'lease-expiry-user'}).lean();
  assert.equal(replacementLeaseUser.activeRegistrationReservationId,'replacement-lease-owner');
  await User.updateOne({id:'lease-expiry-user'},{$unset:{activeRegistrationReservationId:1,activeRegistrationReservationExpiresAt:1}});

  // Transaction-unavailable deployments fail closed with a controlled 503.
  await User.create({id:'unsupported-txn-user',email:'unsupported-txn-user@example.test',name:'Unsupported transaction user',role:'student',accountStatus:'active',emailVerified:true,passwordHash:await bcrypt.hash(password,10)});
  const unsupportedTxnToken=(await request('/auth/login',null,{email:'unsupported-txn-user@example.test',password})).token;
  const originalConnectionTransaction=mongoose.connection.transaction.bind(mongoose.connection);
  mongoose.connection.transaction=async()=>{ const error=new Error('Transaction numbers are only allowed on a replica set member or mongos'); error.code=20; error.codeName='IllegalOperation'; throw error; };
  let unsupportedTxnResponse;
  try {
   unsupportedTxnResponse=await fetch(`${base}/hackathons/registration-race-event/register`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${unsupportedTxnToken}`},body:JSON.stringify({type:'solo'})});
  } finally { mongoose.connection.transaction=originalConnectionTransaction; }
  assert.equal(unsupportedTxnResponse.status,503);
  assert.equal(await Registration.countDocuments({hackathonId:'registration-race-event',userId:'unsupported-txn-user'}),0);
  const unsupportedTxnUser=await User.findOne({id:'unsupported-txn-user'}).lean();
  assert.equal(unsupportedTxnUser.activeRegistrationReservationId,undefined);

  await request(`/teams/${team.id}/transfer`,member.token,{newLeaderId:member.id},403);
  await request(`/teams/${team.id}/transfer`,leader.token,{newLeaderId:outsider.id},400);
  await request('/teams/leave',leader.token,{},403);
  await request(`/teams/${team.id}/transfer`,leader.token,{newLeaderId:member.id});
  await request(`/teams/${team.id}/transfer`,member.token,{newLeaderId:leader.id});
  await request('/teams/leave',member.token,{});
  assert.equal((await User.findOne({id:member.id})).teamId,undefined);
  // This suite tests payment locking and receipt access, not the separate cooldown timer.
  await User.updateOne({id:member.id},{$unset:{teamLeaveCooldownUntil:1}});
  await request('/teams/join',member.token,{teamCode:team.id});
  await request(`/teams/${team.id}/kick`,member.token,{userId:leader.id},403);
  await request(`/teams/${team.id}/kick`,leader.token,{userId:member.id});
  assert.ok(!(await User.findOne({id:member.id})).teamId);
  await request('/teams/join',member.token,{teamCode:team.id});
  const {registration:reg}=await request(`/hackathons/${event.id}/register`,leader.token,{type:'team',teamId:team.id,feeAmount:1});
  assert.equal(reg.feeAmount,200); assert.equal(reg.rosterMembers.length,2);
  assert.equal((await Team.findOne({id:team.id})).isLocked,true);
  await request('/teams/leave',member.token,{},403);
  await request(`/teams/${team.id}/kick`,leader.token,{userId:member.id},403);
  await request(`/teams/${team.id}`,leader.token,undefined,403,'DELETE');
  await request(`/hackathons/${event.id}/register`,leader.token,{type:'team',teamId:team.id},409);
  // Real 1x1 PNG. A MIME label alone must never turn arbitrary bytes into a receipt.
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aY9kAAAAASUVORK5CYII=','base64');
  assert.ok(png.length >= 32);
  const proof={transactionReference:'LOCAL-UTR-123456',paymentProofUrl:`data:image/png;base64,${png.toString('base64')}`};
  await request(`/hackathons/${event.id}/payment-proof`,leader.token,{...proof,paymentProofUrl:'data:image/png;base64,aGVsbG8='},400);
  assert.equal((await Registration.findOne({id:reg.id})).paymentStatus,'pending_proof');
  await request(`/hackathons/${event.id}/payment-proof`,leader.token,proof);
  await request(`/hackathons/${event.id}/payment-proof`,leader.token,proof,400);
  await request('/hackathons/'+event.id+'/register',outsider.token,{type:'solo'});
  await request('/hackathons/'+event.id+'/payment-proof',outsider.token,proof,409);
  const stored=await Registration.findOne({id:reg.id}); assert.equal(stored.paymentStatus,'payment_under_review');
  assert.equal(stored.storageProvider,'gridfs');
  assert.equal(stored.paymentProofUrl,`/api/student/registrations/${reg.id}/receipt/file`);
  assert.equal(stored.proofMimeType,'image/png'); assert.equal(stored.proofSizeBytes,png.length);
  const file=await mongoose.connection.db.collection('paymentProofs.files').findOne({_id:new mongoose.Types.ObjectId(stored.storagePath)});
  assert.equal(file.length,png.length);
  const queue=await request('/admin/payments',admin); assert.equal(queue.summary.pendingCount,1);
  await request(`/admin/payments/${reg.id}/receipt`,outsider.token,undefined,403);
  await request(`/admin/payments/${reg.id}/review`,outsider.token,{decision:'approve'},403);
  await request(`/admin/payments/${reg.id}/receipt`,null,undefined,401);
  assert.equal((await request(`/admin/payments/${reg.id}/receipt`,admin)).storageProvider,'gridfs');
  for (const token of [leader.token,member.token,admin]) {
   const response=await fetch(`${base}/student/registrations/${reg.id}/receipt/file`,{headers:{Authorization:`Bearer ${token}`}});
   assert.equal(response.status,200); assert.equal(response.headers.get('content-type'),'image/png');
   assert.match(response.headers.get('cache-control'),/private.*no-store/);
   assert.equal(response.headers.get('x-content-type-options'),'nosniff');
   assert.deepEqual(Buffer.from(await response.arrayBuffer()),png);
  }
  const adminFile=await fetch(`${base}/admin/payments/${reg.id}/receipt/file`,{headers:{Authorization:`Bearer ${admin}`}});
  assert.equal(adminFile.status,200); assert.deepEqual(Buffer.from(await adminFile.arrayBuffer()),png);
  const ownStoragePath=stored.storagePath;
  const otherObject=await uploadProofToGridFS({buffer:png,mimeType:'image/png',extension:'png',registrationId:'different-registration-fixture',userId:outsider.id});
  assert.equal(otherObject.success,true);
  try {
   for (const invalidPath of ['not-an-object-id','']) {
    await Registration.updateOne({id:reg.id},{$set:{storagePath:invalidPath}});
    const response=await fetch(`${base}/student/registrations/${reg.id}/receipt/file`,{headers:{Authorization:`Bearer ${leader.token}`}});
    const body=await response.text(); assert.equal(response.status,404); if (invalidPath) assert.equal(body.includes(invalidPath),false); assert.equal(body.includes('storagePath'),false);
   }
   await Registration.updateOne({id:reg.id},{$set:{storagePath:otherObject.storagePath}});
   const crossReference=await fetch(`${base}/student/registrations/${reg.id}/receipt/file?storagePath=${ownStoragePath}`,{headers:{Authorization:`Bearer ${leader.token}`}});
   const crossBody=await crossReference.text(); assert.equal(crossReference.status,404); assert.equal(crossBody.includes(otherObject.storagePath),false); assert.equal(crossBody.includes('different-registration-fixture'),false);
   await Registration.updateOne({id:reg.id},{$unset:{storagePath:1}});
   const missingPath=await fetch(`${base}/student/registrations/${reg.id}/receipt/file`,{headers:{Authorization:`Bearer ${leader.token}`}});
   assert.equal(missingPath.status,404); assert.equal((await missingPath.text()).includes(ownStoragePath),false);
  } finally {
   await Registration.updateOne({id:reg.id},{$set:{storagePath:ownStoragePath}});
   await deleteGridFSProof(otherObject.fileId);
  }
  const ownerSessions=await Session.find({userId:leader.id}); assert.ok(ownerSessions.length);
  try {
   await Session.updateMany({userId:leader.id},{$set:{revokedAt:new Date()}});
   const revoked=await fetch(`${base}/student/registrations/${reg.id}/receipt/file`,{headers:{Authorization:`Bearer ${leader.token}`} });
   assert.equal(revoked.status,401); assert.equal((await revoked.text()).includes(ownStoragePath),false);
   await Session.updateMany({userId:leader.id},{$set:{revokedAt:null,expiresAt:new Date(Date.now()-1000)}});
   const expired=await fetch(`${base}/student/registrations/${reg.id}/receipt/file`,{headers:{Authorization:`Bearer ${leader.token}`} });
   assert.equal(expired.status,401); assert.equal((await expired.text()).includes(ownStoragePath),false);
  } finally {
   await Session.updateMany({userId:leader.id},{$set:{revokedAt:null,expiresAt:new Date(Date.now()+3600000)}});
  }
  await request(`/student/registrations/${reg.id}/receipt/file`,outsider.token,undefined,403);
  await request(`/student/registrations/${reg.id}/receipt/file`,null,undefined,401);
  await request(`/student/registrations/${reg.id}/receipt`,outsider.token,undefined,403);
  await request(`/student/registrations/${reg.id}/receipt`,null,undefined,401);
  await request(`/admin/payments/${reg.id}/receipt/file`,outsider.token,undefined,403);
  await request(`/admin/payments/${reg.id}/receipt/file`,null,undefined,401);
  for(const role of ['mentor','judge']){
   await request(`/student/registrations/${reg.id}/receipt`,roleTokens[role],undefined,403);
   await request(`/student/registrations/${reg.id}/receipt/file`,roleTokens[role],undefined,403);
   await request(`/admin/payments/${reg.id}/receipt`,roleTokens[role],undefined,403);
   await request(`/admin/payments/${reg.id}/receipt/file`,roleTokens[role],undefined,403);
  }
  await request(`/admin/payments/${reg.id}/review`,admin,{decision:'reject',reason:'Isolated test rejection'});
  await request(`/hackathons/${event.id}/retry-payment`,leader.token,{});
  await request(`/hackathons/${event.id}/payment-proof`,leader.token,{...proof,transactionReference:'LOCAL-UTR-654321'});
  await request(`/admin/payments/${reg.id}/review`,admin,{decision:'approve'});
  const approved=await Registration.findOne({id:reg.id}); assert.equal(approved.status,'registered'); assert.equal(approved.reviewHistory.length,4);
  // Ordinary repeats are blocked; an explicit, reasoned opposite decision is recorded as a re-audit.
  await request(`/admin/payments/${reg.id}/review`,admin,{decision:'approve'},409);
  await request(`/admin/payments/${reg.id}/review`,admin,{decision:'approve',reason:'Duplicate same decision',reAudit:true},409);
  await request(`/admin/payments/${reg.id}/review`,admin,{decision:'reject',reAudit:true},400);
  assert.equal((await Registration.findOne({id:reg.id})).reviewHistory.length,4);
  await request(`/admin/payments/${reg.id}/review`,admin,{decision:'reject',reason:'Verified-payment re-audit',reAudit:true});
  assert.equal((await Registration.findOne({id:reg.id})).paymentStatus,'rejected');
  const rejectedReAuditTeam=await Team.findOne({id:team.id});
  assert.equal(rejectedReAuditTeam.isLocked,true,'Rejected payment remains retryable with the same frozen squad roster');
  assert.equal(rejectedReAuditTeam.lockedForHackathonId,event.id);
  await request(`/admin/payments/${reg.id}/review`,admin,{decision:'reject',reason:'Repeated re-audit must not notify twice',reAudit:true},409);
  assert.equal((await Registration.findOne({id:reg.id})).reviewHistory.length,5);
  await request(`/admin/payments/${reg.id}/review`,admin,{decision:'approve',reason:'Rejected-payment re-audit',reAudit:true});
  await request(`/admin/payments/${reg.id}/review`,admin,{noteOnly:true,reason:'Isolated audit note'});
  const reaudited=await Registration.findOne({id:reg.id}); assert.equal(reaudited.status,'registered'); assert.equal(reaudited.reviewHistory.length,7);
  assert.equal(reaudited.reviewHistory.at(-1).status,'note_updated');
  await request(`/hackathons/${event.id}/retry-payment`,leader.token,{},404);
  assert.equal(mail.filter(m=>m.template==='payment_review_notification').length,2);
  const disposableTeam=await request('/teams',outsider.token,{name:'QA-2026-11-02-DISBAND'});
  await request(`/teams/${disposableTeam.id}`,member.token,undefined,403,'DELETE');
  await request(`/teams/${disposableTeam.id}`,outsider.token,undefined,200,'DELETE');
  assert.equal(await Team.countDocuments({id:disposableTeam.id}),0);
  assert.ok(!(await User.findOne({id:outsider.id})).teamId);
  const free=await request('/hackathons',admin,{name:'QA-2026-11-02-FREE',registrationStart:'2020-01-01',registrationEnd:'2099-01-01',entryType:'free',fee:0,teamSizeMin:1,teamSizeMax:4});
  await request(`/hackathons/${free.id}/open-registration`,admin,{});
  // The single-hackathon participation rule is outside this free-event check.
  await Registration.deleteOne({userId:outsider.id,hackathonId:event.id});
  const freeReg=await request(`/hackathons/${free.id}/register`,outsider.token,{type:'solo'});
  assert.equal(freeReg.registration.feeAmount,0); assert.equal(freeReg.registration.status,'registered');
 } finally {
  setTestAppsScriptDispatcher(null); if(server?.listening) await new Promise(resolve=>server.close(resolve));
  await mongoose.disconnect(); await mongo.stop();
 }
});



