import {randomUUID} from 'node:crypto';
import {ApiError} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';

type PriceReview={product_id:string;price_cents:number|null;changed:number};
const reviewLifetime=24*60*60_000;
const reviewId=(id:string)=>id[14]?.toLowerCase()==='8';
export const changedClonePrice=()=>new ApiError(409,'MAKE_PRICE_CHANGED','到手价刚被更新，请重新核对后再出片');

export function startClonePriceReview(db:LedgerDatabase,userId:string,productId:string,priceCents:number|null,now:number){
 // UUID v8 marks reviewed requests so expired reviews cannot fall back to the legacy path.
 // Older hosts pass this UUID through in their existing requestId field.
 const uuid=randomUUID(),requestId=uuid.slice(0,14)+'8'+uuid.slice(15);
 db.prepare('DELETE FROM make_price_reviews WHERE created_at<=?').run(now-reviewLifetime);
 db.prepare('INSERT INTO make_price_reviews(user_id,request_id,product_id,price_cents,created_at) VALUES(?,?,?,?,?)')
  .run(userId,requestId,productId,priceCents,now);
 return {requestId,price:priceCents===null?null:priceCents/100};
}

export function readClonePriceReview(db:LedgerDatabase,userId:string,requestId:string,now:number){
 if(!reviewId(requestId))return;
 const review=db.prepare('SELECT product_id,price_cents,changed FROM make_price_reviews WHERE user_id=? AND request_id=? AND created_at>?')
  .get(userId,requestId,now-reviewLifetime) as PriceReview|undefined;
 if(!review)throw new ApiError(409,'MAKE_PRICE_REVIEW_EXPIRED','核价记录已过期，请重新核对到手价');
 return review;
}

export function verifyClonePriceReview(db:LedgerDatabase,userId:string,requestId:string,productId:string|null,priceCents:number|null,now:number){
 const review=readClonePriceReview(db,userId,requestId,now);
 if(review&&(review.changed||review.product_id!==productId||review.price_cents!==priceCents))throw changedClonePrice();
}
