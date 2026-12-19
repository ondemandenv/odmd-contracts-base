import {Construct, IConstruct} from "constructs";
import {OdmdBuildNetworking} from "./repos/__networking/odmd-build-networking";
import {OdmdBuildDefaultVpcRds} from "./repos/_default-vpc-rds/odmd-build-default-vpc-rds";
import {AnyOdmdEnVer, OdmdEnver} from "./model/odmd-enver";
import {OdmdBuild} from "./model/odmd-build";
import {OdmdBuildDefaultKubeEks} from "./repos/_default-kube-eks/odmd-build-default-kube-eks";
import {Aspects} from "aws-cdk-lib";
import {OdmdAspect} from "./model/odmd-aspect";
import {execSync} from "child_process";
import {
    AccountsCentralView,
    DnsConfig,
    GithubReposCentralView,
    OdmdContractsCentralView
} from "./OdmdContractsCentralView";
import {OdmdBuildContractsLib} from "./repos/__contracts/odmd-build-contracts-lib";
import {OdmdCrossRefConsumer} from "./model/odmd-cross-refs";
import {OdmdShareIn} from "./model/odmd-share-refs";
import {OdmdEnverCtnImg} from "./model/odmd-enver-ctn-img";
import {OdmdBuildUserAuth} from "./repos/__user-auth/odmd-build-user-auth";
import {OdmdEnverCdk} from "./model/odmd-enver-cdk";
import * as fs from "node:fs";
import * as path from "node:path";


export abstract class OndemandContracts<
    A extends AccountsCentralView,
    G extends GithubReposCentralView,
    C extends OdmdBuildContractsLib<A, G>
>
    extends Construct implements OdmdContractsCentralView<A, G, C> {

    static readonly RES_PREFIX = "odmd-"
    static readonly REGEX_DBClusterIdentifier = /^[a-z](?:(?![-]{2,})[a-z0-9-]){1,62}(?<!-)$/
    static readonly REGEX_DabaseName = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/
    static readonly STACK_PARAM_ODMD_DEP_REV = 'odmdDepRev'
    static readonly STACK_PARAM_ODMD_BUILD = 'odmdBuildId'
    static readonly STACK_PARAM_BUILD_SRC_REV = 'buildSrcRev'
    static readonly STACK_PARAM_BUILD_SRC_REF = 'buildSrcRef'
    static readonly STACK_PARAM_BUILD_SRC_REPO = 'buildSrcRepo'


    protected _userAuth?: OdmdBuildUserAuth;
    get userAuth(): OdmdBuildUserAuth | undefined {
        return this._userAuth;
    }

    protected _networking?: OdmdBuildNetworking;
    get networking(): OdmdBuildNetworking | undefined {
        return this._networking;
    }

    protected _eksCluster?: OdmdBuild<OdmdEnverCdk>;
    get eksCluster(): OdmdBuild<OdmdEnverCdk> | undefined {
        return this._eksCluster;
    }

    protected _defaultVpcRds?: OdmdBuildDefaultVpcRds;
    get defaultVpcRds(): OdmdBuildDefaultVpcRds | undefined {
        return this._defaultVpcRds;
    }

    protected _defaultEcrEks?: OdmdBuildDefaultKubeEks;
    get defaultEcrEks(): OdmdBuildDefaultKubeEks | undefined {
        return this._defaultEcrEks;
    }

    // TODO: widen return type to `keyof A` so callers that have A extending AccountsCentralView
    //       (e.g. kk's Accounts with `workspace1`) can index this.accounts[result] without a cast.
    //       Runtime already returns the correct string; only the TS type is narrower than it
    //       should be. Currently forces callers like zoneNameForAccount/zoneIdForAccount to
    //       accept `keyof A` but rely on `getAccountName` returning `keyof AccountsCentralView`.
    public getAccountName(accId: string): keyof AccountsCentralView {
        return Object.entries(this.accounts).find(([k, v]) => v == accId)![0] as keyof AccountsCentralView
    }

    abstract get allAccounts(): string[]

    /**
     * DNS configuration for this customer. Returns `undefined` when the customer does
     * not manage DNS via the platform. Replaces the old `subDomain` + `accountToOdmdHostedZone`
     * pair; all zone names are now derivable from `dnsConfig.subDomain` + account keys
     * unless overridden inside `dnsConfig.accounts`.
     */
    get dnsConfig(): DnsConfig | undefined {
        return undefined
    }

    /**
     * Auto-derived label (subdomain first-label) for an account name:
     *   workspace<N> → ws<N>
     *   central      → undefined (central has no label; it IS the parent zone)
     *   anything else (networking, custom accounts) → the raw account name
     */
    private defaultAccountLabel(accountName: keyof A): string | undefined {
        const n = String(accountName)
        if (n === 'central') return undefined
        const m = n.match(/^workspace(\d+)$/)
        if (m) return `ws${m[1]}`
        return n
    }

    /**
     * Effective zone name for the given account, honoring explicit overrides in
     * `dnsConfig.accounts[name]` and falling back to convention-based derivation.
     * Returns `undefined` when DNS is not configured or when the account is
     * explicitly opted-out (`accounts[name] === undefined` with the key present).
     */
    public zoneNameForAccount(accountName: keyof A): string | undefined {
        const cfg = this.dnsConfig
        if (!cfg) return undefined

        const nStr = String(accountName)
        if (nStr === 'central') return `${cfg.subDomain}.odmd.uk`

        // Explicit opt-out: key present in `accounts` with undefined value.
        if (cfg.accounts && Object.prototype.hasOwnProperty.call(cfg.accounts, nStr)) {
            const override = cfg.accounts[nStr]
            if (override === undefined) return undefined
            const label = override.subDomain ?? this.defaultAccountLabel(accountName)
            if (!label) return undefined
            return `${label}.${cfg.subDomain}.odmd.uk`
        }

        const label = this.defaultAccountLabel(accountName)
        if (!label) return undefined
        return `${label}.${cfg.subDomain}.odmd.uk`
    }

    /** Explicit zone id if declared (reuse manual zone); undefined when auto-managed. */
    public zoneIdForAccount(accountName: keyof A): string | undefined {
        const cfg = this.dnsConfig
        if (!cfg) return undefined
        if (String(accountName) === 'central') return cfg.hostedZoneId
        return cfg.accounts?.[String(accountName)]?.hostedZoneId
    }

    /**
     * True when the platform is responsible for creating the account's zone
     * (name resolves AND no explicit zone id given).
     * NOTE: central auto-creation is future work; today returns false for 'central'
     * so nothing attempts to create it on the center account.
     */
    public zoneIsAutoManaged(accountName: keyof A): boolean {
        if (String(accountName) === 'central') return false
        const name = this.zoneNameForAccount(accountName)
        if (!name) return false
        return this.zoneIdForAccount(accountName) === undefined
    }

    protected _contractsLibBuild: C;
    get contractsLibBuild(): C {
        if (!this._contractsLibBuild) {
            throw new Error('Contracts Lib not initialized yet')
        }
        return this._contractsLibBuild
    }

    abstract createContractsLibBuild(): C

    abstract get accounts(): A

    get githubRepos(): G {
        throw new Error("abstract!")
    }

    protected _builds: Array<OdmdBuild<AnyOdmdEnVer>> = []

    public get odmdBuilds(): Array<OdmdBuild<AnyOdmdEnVer>> {
        return this._builds
    }

    public static readonly BUILD_ID_name = 'ODMD_build_id'
    public static get BUILD_ID_value(): string | undefined {
        return process.env[this.BUILD_ID_name]
    }

    public static readonly REV_REF_name = 'ODMD_rev_ref'

    public static get REV_REF_value(): string | undefined {
        return process.env[this.REV_REF_name]
    }

    constructor(scope: IConstruct, id?: string) {
        super(scope, id ?? 'ondemandenv');

        const aspects = Aspects.of(scope);
        if (!aspects.all.find(a => a instanceof OdmdAspect)) {
            aspects.add(new OdmdAspect())
        }

        // Initialize all builds
        this.initializeBuilds();
    }

    // Main initialization method
    protected initializeBuilds(): void {
        this._contractsLibBuild = this.createContractsLibBuild();
        if (this.githubRepos.__userAuth) {
            this.initializeUserAuth();
        }
        if (this.githubRepos.__networking && this.accounts.networking) {
            this.initializeNetworking();
        } else if (this.githubRepos.__networking || this.accounts.networking) {
            throw new Error(`githubRepos.__networking: ${
                this.githubRepos.__networking
            } accounts.networking: ${
                this.accounts.networking
            } have to be defined together to define networking `);

        }
        if (this.githubRepos.__eks) {
            this.initializeEksCluster();
        }
        if (this.githubRepos._defaultVpcRds) {
            this.initializeDefaultVpcRds()
        }
        if (this.githubRepos._defaultKubeEks) {
            this.initializeDefaultKubeEks()
        }
    }


    protected initializeUserAuth(): void {
        // this._userAuth = new OdmdBuildUserAuth(this);
        throw new Error('initializeUserAuth is not implemented/overridden !')
    }

    protected initializeNetworking(): void {
        throw new Error('initializeNetworking is not implemented/overridden !')
    }

    protected initializeEksCluster(): void {
        throw new Error('initializeEksCluster is not implemented/overridden !')
    }

    protected initializeDefaultVpcRds(): void {
        this._defaultVpcRds = new OdmdBuildDefaultVpcRds(this);
    }

    protected initializeDefaultKubeEks(): void {
        this._defaultEcrEks = new OdmdBuildDefaultKubeEks(this);
    }

    getTargetEnver(buildId = OndemandContracts.BUILD_ID_value, enverRef = OndemandContracts.REV_REF_value) {

        //ODMD_rev_ref=b..master-_b..ta

        if (!buildId || !enverRef) {
            console.warn(`buildId: ${buildId}, enverRef: ${enverRef} not found, auto enver discover now ...`)
            const repoBranch = execSync('git branch --show-current', {encoding: 'utf-8'}).trim()
            const repoName = execSync('git remote get-url origin', {encoding: 'utf-8'}).trim()

            for (const b of this.odmdBuilds) {
                for (const e of b.envers) {
                    if (e.targetRevision.value == repoBranch && repoName.endsWith(b.gitHubRepo.owner + '/' + b.gitHubRepo.name + '.git')) {
                        return e
                    }
                }
            }

            throw new Error(`enver discover by: repo:${repoName}, branch: ${repoBranch} failed, try assign buildId/enverRef manually`)
        }
        const b = this.odmdBuilds.find(b => b.buildId == buildId)
        if (!b) {
            throw new Error(`can't find build by id:${buildId}`)
        }

        const found = b.envers.find(e => e.targetRevision.toPathPartStr() == enverRef)
        if (found) {
            if (found.targetRevision.type == "b") {
                const currentBranch = execSync('git rev-parse --abbrev-ref HEAD').toString().trim()
                if (currentBranch != found.targetRevision.value) {
                    console.warn(`currentBranch[ ${currentBranch} ]!= found.targetRevision.value[ ${found.targetRevision.value} ]`)
                }
            } else {
                const currentTags = execSync('git tag --points-at HEAD').toString().trim().split('\n')
                if (!currentTags.find(t => t == found.targetRevision.value)) {
                    console.warn(`currentTags[ ${currentTags.join()} ] not including found.targetRevision.value[ ${found.targetRevision.value} ]`)
                }
            }
            return found
        }
        throw new Error(`can't find envers by ref:${enverRef} in buildId:${buildId}`)
    }

    /**
     * Pure lookup by buildId + revPathPart — no git branch/tag check (getTargetEnver warns/throws
     * based on the local checkout, which is wrong for callers resolving a producer from another repo).
     */
    getEnver(buildId: string, enverRef: string): AnyOdmdEnVer | undefined {
        return this.odmdBuilds
            .find(b => b.buildId === buildId)
            ?.envers.find(e => e.targetRevision.toPathPartStr() === enverRef)
    }

    /**
     *
     * @param s  `${OdmdCrossRefConsumer.OdmdRef_prefix}\${${this.node.path}}`
     * @param s  "OdmdRefConsumer: ${a/b/c}"
     *
     */
    public getRefConsumerFromOdmdRef(s: string): OdmdCrossRefConsumer<AnyOdmdEnVer, AnyOdmdEnVer> {
        if (!s.startsWith(OdmdCrossRefConsumer.OdmdRef_prefix + "${")) {
            throw new Error('Only OdmdRefConsumer')
        }

        const tmp = s.substring(OdmdCrossRefConsumer.OdmdRef_prefix.length + 2)
        const targetPath = tmp.substring(0, tmp.indexOf("}"));

        for (const b of this.odmdBuilds) {
            const f = b.node.findAll().find(e => e.node.path == targetPath)
            if (f) {
                return f as OdmdCrossRefConsumer<AnyOdmdEnVer, AnyOdmdEnVer>;
            }
        }
        throw new Error('/')
    }

    //being used in OdmdCrossRefConsumer.getSharedValue
    private readonly _sharingIns: Map<string, OdmdShareIn> = new Map<string, OdmdShareIn>();


    public odmdValidate() {
        function onlyProducerAllowed(enver: IConstruct) {
            const f = enver.node.findAll().find(n => n instanceof OdmdCrossRefConsumer)
            if (f) {
                throw new Error(`onlyProducerAllowed but found: ${enver.node.path} contains ${f.node.path}`)
            }
        }

        this.contractsLibBuild.envers.forEach(enver => {
            onlyProducerAllowed(enver);
        })

        this._builds.forEach(b => {
            const ensureDoc = (label: string, docPath: string) => {
                if (!docPath || docPath.trim().length == 0) {
                    throw new Error(`${label} doc path missing`);
                }
                const resolved = path.isAbsolute(docPath) ? docPath : path.resolve(process.cwd(), docPath);
                if (!fs.existsSync(resolved)) {
                    throw new Error(`${label} doc path not found: ${docPath}`);
                }
            };

            ensureDoc(`${b.buildId}.serviceOverviewMD`, b.serviceOverviewMD);
            ensureDoc(`${b.buildId}.serviceContextMD`, b.serviceContextMD);
            b.envers.forEach(enver => {
                ensureDoc(`${b.buildId}/${enver.targetRevision.toPathPartStr()}.enverContextMD`, enver.enverContextMD);
                if (enver instanceof OdmdEnverCtnImg) {
                    onlyProducerAllowed(enver);
                }
                if (enver.subdomain && enver.subdomain.toLowerCase() != enver.subdomain) {
                    throw new Error(b.buildId + '/' + enver.subdomain + ' has to be lower case!!')
                }
            })
        })


        this.node.findAll().filter(enver => enver instanceof OdmdCrossRefConsumer).forEach(enver => {
            const c = enver as OdmdCrossRefConsumer<AnyOdmdEnVer, AnyOdmdEnVer>
            if (c.owner.targetAWSRegion != c.producer.owner.targetAWSRegion) {
                throw new Error(` cross region is not supported: consumer ${c.owner.node.path} in region ${c.owner.targetAWSRegion}, but producer ${c.producer.node.path} is in region ${c.producer.owner.targetRevision}`)
            }
        })

        /*
        A constellation is the closure of producer/consumer edges from any starting enver.
        Within one constellation a build MUST resolve to exactly one enver: two envers of the
        same build in one closure means two sources of truth for one bounded context, so
        consumers of that build disagree about which instance is authoritative.

        Uniform wiring (every consumer picking the same revision) satisfies this by
        construction; hand-wired non-uniform constellations (e.g. a `dev` enver reusing `mock`
        upstreams, per the backwards-only reference rule) can violate it silently -- nothing
        else here compares revisions, and OdmdCrossRefConsumer only rejects consuming from the
        consumer's OWN build.
         */
        const allEnvers = this.node.findAll().filter(n => n instanceof OdmdEnver) as AnyOdmdEnVer[]
        const producerEnversOf = (e: AnyOdmdEnVer) => e.node.findAll()
            .filter(n => n instanceof OdmdCrossRefConsumer)
            .map(n => (n as OdmdCrossRefConsumer<AnyOdmdEnVer, AnyOdmdEnVer>).producer.owner)
            .filter(p => p != undefined)
        allEnvers.forEach(root => {
            const closure = new Set<AnyOdmdEnVer>([root])
            const pending = [root]
            while (pending.length > 0) {
                const cur = pending.pop()!
                producerEnversOf(cur).forEach(nxt => {
                    if (!closure.has(nxt)) {
                        closure.add(nxt)
                        pending.push(nxt)
                    }
                })
            }
            const byBuildId = new Map<string, AnyOdmdEnVer[]>()
            closure.forEach(e => {
                const buildId = e.owner.buildId
                if (!byBuildId.has(buildId)) {
                    byBuildId.set(buildId, [])
                }
                byBuildId.get(buildId)!.push(e)
            })
            byBuildId.forEach((envers, buildId) => {
                if (envers.length > 1) {
                    throw new Error(`constellation rooted at ${root.owner.buildId}/${root.targetRevision.toPathPartStr()}`
                        + ` reaches ${envers.length} envers of build ${buildId}:`
                        + ` ${envers.map(e => e.targetRevision.toPathPartStr()).join(', ')}`
                        + ` -- a build must resolve to exactly one enver per constellation`)
                }
            })
        })


        let tmpSet = new Set(this.odmdBuilds);
        if (tmpSet.size != this.odmdBuilds.length) {
            tmpSet.forEach(b => {
                const i = this.odmdBuilds.indexOf(b)
                this.odmdBuilds.splice(i, 1)
            })

            throw new Error('duplicated envers?!')
        }

        this._builds.forEach(b => {
            if (!(b instanceof OdmdBuildDefaultVpcRds || b instanceof OdmdBuildDefaultKubeEks)
                && (b.envers == undefined || b.envers.length == 0)) {
                throw new Error(b.buildId + ' has 0 envers defined!')
            }

            b.envers.forEach(enver => {
                if (!this.contractsLibBuild.envers.find(ce => ce.targetAWSRegion == enver.targetAWSRegion)) {
                    throw new Error(`${b.buildId}/${enver.targetRevision.toPathPartStr()}  region: ${enver.targetAWSRegion} is not found in contractsLibBuild.envers`)
                }
            })

        })
        const cfg = this.dnsConfig
        if (cfg) {
            if (cfg.subDomain !== cfg.subDomain.toLowerCase() || cfg.subDomain.length === 0) {
                throw new Error(`dnsConfig.subDomain must be lowercase non-empty, got "${cfg.subDomain}"`)
            }

            // Resolve each account's zone name; enforce invariants and collision-free.
            const byName = new Map<string, string>()
            for (const accountName of Object.keys(this.accounts) as (keyof A)[]) {
                const name = this.zoneNameForAccount(accountName)
                if (!name) continue
                if (name !== name.toLowerCase()) {
                    throw new Error(`Zone "${name}" for account "${String(accountName)}" must be lowercase`)
                }
                // Non-central zones must be direct children of <subDomain>.odmd.uk.
                if (String(accountName) !== 'central') {
                    const labels = name.split('.')
                    if (labels[1] !== cfg.subDomain) {
                        throw new Error(
                            `Zone "${name}" for account "${String(accountName)}" must have "${cfg.subDomain}" as parent label`
                        )
                    }
                }
                const prior = byName.get(name)
                if (prior) {
                    throw new Error(
                        `Zone name collision: accounts "${prior}" and "${String(accountName)}" both resolve to "${name}"`
                    )
                }
                byName.set(name, String(accountName))
            }
        }

    }
}
