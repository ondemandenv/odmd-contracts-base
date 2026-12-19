import { App, Stack } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { OdmdEnver } from '../lib/model/odmd-enver';
import { SRC_Rev_REF } from '../lib/model/odmd-build';
import { OndemandContracts } from '../lib/OndemandContracts';
import { AccountsCentralView, GithubReposCentralView } from '../lib/OdmdContractsCentralView';
import { OdmdBuildContractsLib } from '../lib/repos/__contracts/odmd-build-contracts-lib';

class TestEnver extends OdmdEnver<any> {
}

function makeEnver(buildId: string, rev: string, region = 'us-west-1', account = '590184130740', central = '590184031795') {
    const app = new App();
    const build = new Construct(app, 'Build') as any;
    build.buildId = buildId;
    build.contracts = { accounts: { central } };
    return new TestEnver(build, account, region, new SRC_Rev_REF('b', rev));
}

class MinimalContracts extends OndemandContracts<AccountsCentralView, GithubReposCentralView, OdmdBuildContractsLib<AccountsCentralView, GithubReposCentralView>> {
    createContractsLibBuild(): OdmdBuildContractsLib<AccountsCentralView, GithubReposCentralView> {
        // @ts-ignore
        return { envers: [], packageName: '@x/y' } as OdmdBuildContractsLib<any, any>;
    }
    get accounts(): AccountsCentralView {
        return { central: '000' } as any;
    }
    get allAccounts(): string[] {
        return ['000'];
    }
    get githubRepos(): GithubReposCentralView {
        return { githubAppId: '1', __contracts: { owner: 'x', name: 'y', ghAppInstallID: 1 } } as any;
    }
}

describe('request channel getters', () => {
    test('queue name sanitizes the rev and keeps the build id', () => {
        expect(makeEnver('coffee-shop-foundation', 'master').requestQueueName)
            .toBe('odmd-req-coffee-shop-foundation-b--master');
        const tag = new TestEnver(
            (() => {
                const app = new App();
                const build = new Construct(app, 'Build') as any;
                build.buildId = 'x';
                build.contracts = { accounts: { central: '590184031795' } };
                return build;
            })(),
            '590184130740', 'us-west-1', new SRC_Rev_REF('t', 'v1.0.0'));
        expect(tag.requestQueueName).toBe('odmd-req-x-t--v1-0-0');
    });

    test('queue arn and url use the producer region and the center account', () => {
        const e = makeEnver('coffee-shop-foundation', 'master', 'us-west-1', '590184130740', '590184031795');
        expect(e.requestQueueArn)
            .toBe('arn:aws:sqs:us-west-1:590184031795:odmd-req-coffee-shop-foundation-b--master');
        expect(e.requestQueueUrl)
            .toBe('https://sqs.us-west-1.amazonaws.com/590184031795/odmd-req-coffee-shop-foundation-b--master');
    });

    test('queue name longer than 76 chars fails at synth', () => {
        expect(() => makeEnver('b'.repeat(60), 'r'.repeat(20)).requestQueueName).toThrow(/too long/);
    });

    test('request role mirrors ctRoRole naming and guards the IAM 64-char limit', () => {
        const e = makeEnver('coffee-shop-foundation', 'master');
        expect(e.requestRoleName).toBe('coffee-shop-foundation-us-west-1590184130740-reqRole');
        expect(e.requestRolePath).toBe('/coffee-shop-foundation/');
        expect(e.requestRoleArn)
            .toBe('arn:aws:iam::590184031795:role/coffee-shop-foundation/coffee-shop-foundation-us-west-1590184130740-reqRole');
        expect(() => makeEnver('b'.repeat(40), 'master').requestRoleName).toThrow(/too long/);
    });
});

describe('OndemandContracts.getEnver', () => {
    test('returns the enver by buildId + revPathPart, undefined otherwise', () => {
        const app = new App();
        const contracts = new MinimalContracts(app);
        const enver = { targetRevision: { toPathPartStr: () => 'b..dev' } } as any;
        (contracts as any)._builds.push({ buildId: 'OdmdKey', envers: [enver] });
        expect(contracts.getEnver('OdmdKey', 'b..dev')).toBe(enver);
        expect(contracts.getEnver('OdmdKey', 'b..main')).toBeUndefined();
        expect(contracts.getEnver('NoSuchBuild', 'b..dev')).toBeUndefined();
    });
});
