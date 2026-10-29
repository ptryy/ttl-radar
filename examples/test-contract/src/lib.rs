//! Test contract for TTL Radar live-network tests.
//!
//! It has one job: write many persistent entries of chosen sizes, so that
//! after the minimum TTL runs out there is more archived state than one
//! restore transaction can bring back. It never extends a TTL.
#![no_std]
use soroban_sdk::{contract, contractimpl, contracttype, Bytes, Env};

#[contracttype]
pub enum DataKey {
    Item(u32),
}

#[contract]
pub struct FillContract;

#[contractimpl]
impl FillContract {
    /// Writes `count` persistent entries with keys `Item(start)` to
    /// `Item(start + count - 1)`. Each value is `size` bytes.
    pub fn fill(env: Env, start: u32, count: u32, size: u32) -> u32 {
        let mut i = 0;
        while i < count {
            let id = start + i;
            let mut value = Bytes::new(&env);
            let chunk = Bytes::from_array(&env, &[(id & 0xff) as u8; 256]);
            while value.len() + 256 <= size {
                value.append(&chunk);
            }
            while value.len() < size {
                value.push_back((id & 0xff) as u8);
            }
            env.storage().persistent().set(&DataKey::Item(id), &value);
            i += 1;
        }
        count
    }

    /// Returns the size in bytes of the value stored at `Item(id)`.
    pub fn size_of(env: Env, id: u32) -> u32 {
        let value: Bytes = env
            .storage()
            .persistent()
            .get(&DataKey::Item(id))
            .unwrap_or_else(|| Bytes::new(&env));
        value.len()
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn fill_writes_entries_of_the_chosen_size() {
        let env = Env::default();
        let id = env.register(FillContract, ());
        let client = FillContractClient::new(&env, &id);
        assert_eq!(client.fill(&10, &3, &64), 3);
        assert_eq!(client.size_of(&10), 64);
        assert_eq!(client.size_of(&12), 64);
        assert_eq!(client.size_of(&13), 0);
    }
}
